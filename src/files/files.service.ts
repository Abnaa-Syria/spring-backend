import {
  BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AuthUser } from '../common/auth.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type UploadPurpose = 'product-image' | 'receipt' | 'attachment';

/** Allowed types, identified by their magic bytes (the client-sent mimetype is not trusted). */
const SIGNATURES: { mime: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 4).toString('hex') === '89504e47' },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 4).toString() === '%PDF' },
];

const ALLOWED: Record<UploadPurpose, string[]> = {
  'product-image': ['image/jpeg', 'image/png', 'image/webp'],
  receipt: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
  attachment: ['image/jpeg', 'image/png', 'image/webp'],
};

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const SIGNED_URL_TTL_SECONDS = 10 * 60;

/**
 * Local-disk file storage (no external service for now).
 *   storage/public/   served as static files under /uploads (product images)
 *   storage/private/  only through short-lived HMAC-signed URLs (receipts, visit photos)
 * Swapping to S3-compatible storage later only touches this service.
 */
@Injectable()
export class FilesService implements OnModuleInit {
  readonly root: string;
  private readonly secret: string;
  private readonly publicBaseUrl: string;

  constructor(private readonly prisma: PrismaService, config: ConfigService) {
    this.root = resolve(config.get<string>('UPLOAD_DIR') ?? 'storage');
    this.secret = config.get<string>('FILE_URL_SECRET') ?? config.getOrThrow<string>('JWT_ACCESS_SECRET');
    this.publicBaseUrl = (config.get<string>('PUBLIC_BASE_URL') ?? `http://localhost:${config.get('PORT') ?? 3000}`).replace(/\/$/, '');
  }

  async onModuleInit() {
    await mkdir(join(this.root, 'public'), { recursive: true });
    await mkdir(join(this.root, 'private'), { recursive: true });
  }

  get publicDir() {
    return join(this.root, 'public');
  }

  async save(file: Express.Multer.File | undefined, purpose: UploadPurpose, user: AuthUser) {
    if (!file) throw new BadRequestException('لم يتم إرسال ملف');
    if (purpose === 'product-image' && !user.permissions.includes('product.write')) throw new ForbiddenException();
    const sig = SIGNATURES.find((s) => s.test(file.buffer));
    if (!sig || !ALLOWED[purpose].includes(sig.mime)) {
      throw new BadRequestException(`نوع الملف غير مسموح. المسموح: ${ALLOWED[purpose].join(', ')}`);
    }
    const isPublic = purpose === 'product-image';
    const now = new Date();
    const key = `${isPublic ? 'public' : 'private'}/${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-${randomBytes(16).toString('hex')}.${sig.ext}`;
    await writeFile(join(this.root, key), file.buffer, { flag: 'wx' });
    const row = await this.prisma.storedFile.create({
      data: {
        storageKey: key,
        mimeType: sig.mime,
        sizeBytes: file.size,
        originalName: file.originalname?.slice(0, 190),
        isPublic,
        uploadedById: user.id,
      },
    });
    return { id: row.id, mimeType: row.mimeType, sizeBytes: row.sizeBytes, url: isPublic ? this.publicUrl(key) : undefined };
  }

  publicUrl(key: string) {
    return `${this.publicBaseUrl}/uploads/${key.replace(/^public\//, '')}`;
  }

  /** Staff can open any file; others only files they uploaded. */
  async signedUrl(id: number, user: AuthUser) {
    const f = await this.prisma.storedFile.findUnique({ where: { id } });
    if (!f) throw new NotFoundException();
    if (f.isPublic) return { url: this.publicUrl(f.storageKey), expiresAt: null };
    if (user.type !== 'STAFF' && f.uploadedById !== user.id && !(await this.sharedThroughRequest(id, user.id))) {
      throw new ForbiddenException();
    }
    const exp = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    return {
      url: `${this.publicBaseUrl}/api/v1/files/${id}/raw?exp=${exp}&sig=${this.sign(id, exp)}`,
      expiresAt: new Date(exp * 1000),
    };
  }

  /**
   * A photo attached to a visit is visible to the people on that visit: the assigned technician
   * (e.g. the customer's photos of the fault) and the customer (the technician's photos).
   */
  private async sharedThroughRequest(fileId: number, userId: number) {
    const n = await this.prisma.serviceRequestAttachment.count({
      where: { fileId, request: { OR: [{ technician: { userId } }, { customer: { userId } }] } },
    });
    return n > 0;
  }

  /** Resolves a signed request to the file on disk, or throws. */
  async resolveSigned(id: number, exp: number, sig: string) {
    const expected = Buffer.from(this.sign(id, exp));
    const given = Buffer.from(sig ?? '');
    if (!exp || exp < Date.now() / 1000 || expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new ForbiddenException('الرابط غير صالح أو انتهت صلاحيته');
    }
    const f = await this.prisma.storedFile.findUnique({ where: { id } });
    if (!f) throw new NotFoundException();
    return { path: join(this.root, f.storageKey), mimeType: f.mimeType };
  }

  /** Ensures a file referenced by another record was uploaded by this user (e.g. a payment receipt). */
  async assertOwned(id: number, userId: number) {
    const f = await this.prisma.storedFile.findUnique({ where: { id } });
    if (!f || f.uploadedById !== userId) throw new BadRequestException('الملف غير موجود');
    return f;
  }

  private sign(id: number, exp: number) {
    return createHmac('sha256', this.secret).update(`${id}.${exp}`).digest('base64url');
  }
}
