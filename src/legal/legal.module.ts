import { Body, Controller, Get, Header, Injectable, Module, NotFoundException, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { IsString, MaxLength } from 'class-validator';
import { CurrentUser, Public, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsModule, SettingsService } from '../settings/settings.module.js';
import { DEFAULT_PRIVACY, DEFAULT_TERMS } from './legal-defaults.js';

const DOCS = {
  terms: { title: 'الشروط والأحكام', fallback: DEFAULT_TERMS },
  privacy: { title: 'سياسة الخصوصية', fallback: DEFAULT_PRIVACY },
} as const;
type DocKey = keyof typeof DOCS;

class UpdateLegalDto {
  @ApiProperty() @IsString() @MaxLength(50_000)
  body: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Renders the simple "## heading / - bullet / paragraph" format as HTML. */
function toHtml(text: string) {
  const out: string[] = [];
  let list = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const bullet = line.startsWith('- ');
    if (list && !bullet) { out.push('</ul>'); list = false; }
    if (!line) continue;
    if (line.startsWith('## ')) out.push(`<h2>${esc(line.slice(3))}</h2>`);
    else if (bullet) {
      if (!list) { out.push('<ul>'); list = true; }
      out.push(`<li>${esc(line.slice(2))}</li>`);
    } else out.push(`<p>${esc(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('\n');
}

function page(title: string, company: string, inner: string) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — ${esc(company)}</title>
<style>
body{margin:0;background:#f5f7fb;color:#1b2b4b;font-family:"Segoe UI",Tahoma,Arial,sans-serif;line-height:1.9}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}
header{background:linear-gradient(90deg,#2E508F,#356AC6);color:#fff;padding:28px 16px}
header div{max-width:760px;margin:0 auto}
h1{margin:0;font-size:24px} .meta{opacity:.85;font-size:14px}
h2{font-size:18px;margin:28px 0 8px;color:#2E508F}
section{background:#fff;border-radius:16px;padding:8px 20px 20px;box-shadow:0 2px 6px rgba(0,0,0,.06)}
li{margin:4px 0} a{color:#2E508F}
</style></head><body><header><div><h1>${esc(title)}</h1><div class="meta">${esc(company)}</div></div></header>
<main><section>${inner}</section></main></body></html>`;
}

@Injectable()
export class LegalService {
  constructor(private readonly prisma: PrismaService, private readonly settings: SettingsService) {}

  private key(doc: string): DocKey {
    if (!(doc in DOCS)) throw new NotFoundException();
    return doc as DocKey;
  }

  private async contact() {
    const s = await this.settings.all();
    const v = (k: string) => String(s[k] ?? '').trim() || '—';
    return { company: v('company.name'), phone: v('company.supportPhone'), whatsapp: v('company.whatsapp'), email: v('company.email') };
  }

  /** The stored (editable) text, with placeholders kept. */
  async raw(doc: string) {
    const k = this.key(doc);
    const row = await this.prisma.setting.findUnique({ where: { key: `legal.${k}` } });
    const v = row?.value as { body?: string; updatedAt?: string } | null;
    return { doc: k, title: DOCS[k].title, body: v?.body ?? DOCS[k].fallback, updatedAt: v?.updatedAt ?? null, isDefault: !v?.body };
  }

  /** The text ready to show, with the company's details filled in. */
  async get(doc: string) {
    const [r, c] = await Promise.all([this.raw(doc), this.contact()]);
    const body = r.body.replace(/\{\{(company|phone|whatsapp|email)\}\}/g, (_, k: keyof typeof c) => c[k]);
    return { doc: r.doc, title: r.title, body, updatedAt: r.updatedAt };
  }

  async html(doc: string) {
    const [d, c] = await Promise.all([this.get(doc), this.contact()]);
    const updated = d.updatedAt ? `<p class="meta" style="color:#6b7a99">آخر تحديث: ${new Date(d.updatedAt).toLocaleDateString('ar-EG')}</p>` : '';
    return page(d.title, c.company, updated + toHtml(d.body));
  }

  /** Public page for store listings: how a customer deletes the account and its data. */
  async deleteAccountHtml() {
    const c = await this.contact();
    const body = `يمكنك حذف حسابك في تطبيق ${c.company} وكل بياناتك الشخصية بنفسك في أي وقت.

## من داخل التطبيق
- افتح التطبيق وسجّل الدخول.
- اذهب إلى: حسابي ← مسح الحساب.
- أدخل رمز التحقق الذي يصلك في رسالة نصية لتأكيد الحذف.

## إذا لم يعد التطبيق متاحاً لديك
تواصل مع خدمة العملاء من نفس رقم الموبايل المسجل، وسيتم حذف الحساب خلال ٣٠ يوماً كحد أقصى:
- خدمة العملاء: ${c.phone}
- واتساب: ${c.whatsapp}
- البريد الإلكتروني: ${c.email}

## ما الذي يتم حذفه
- الاسم ورقم الموبايل والرقم القومي.
- تفاصيل العناوين والموقع على الخريطة.
- المفضلة وسلة المشتريات ومعرّفات الإشعارات والإشعارات.

## ما الذي يتم الاحتفاظ به
الفواتير وسجلات المعاملات المالية وسجل الزيارات، بعد إزالة ما يحدد هويتك منها، للمدة التي يتطلبها القانون.`;
    return page('حذف الحساب والبيانات', c.company, toHtml(body));
  }

  /** Saves the text; an empty body restores the built-in default. */
  async update(doc: string, body: string, actorId: number) {
    const k = this.key(doc);
    const value = { body: body.trim(), updatedAt: new Date().toISOString() };
    await this.prisma.$transaction([
      value.body
        ? this.prisma.setting.upsert({ where: { key: `legal.${k}` }, update: { value }, create: { key: `legal.${k}`, value } })
        : this.prisma.setting.deleteMany({ where: { key: `legal.${k}` } }),
      this.prisma.auditLog.create({ data: { actorId, action: 'legal.update', entity: 'Setting', entityId: `legal.${k}`, data: { length: value.body.length } as Prisma.InputJsonValue } }),
    ]);
    return this.raw(k);
  }
}

@ApiTags('legal')
@Controller('legal')
export class LegalController {
  constructor(private readonly svc: LegalService) {}

  /** Public HTML page for store listings (Google Play requires a deletion URL). */
  @Public()
  @Get('delete-account/page')
  @Header('Content-Type', 'text/html; charset=utf-8')
  deleteAccountPage() {
    return this.svc.deleteAccountHtml();
  }

  @Public()
  @Get(':doc')
  get(@Param('doc') doc: string) {
    return this.svc.get(doc);
  }

  @Public()
  @Get(':doc/page')
  @Header('Content-Type', 'text/html; charset=utf-8')
  html(@Param('doc') doc: string) {
    return this.svc.html(doc);
  }

  @ApiBearerAuth()
  @Get(':doc/source')
  @RequirePermissions('settings.write')
  source(@Param('doc') doc: string) {
    return this.svc.raw(doc);
  }

  @ApiBearerAuth()
  @Put(':doc')
  @RequirePermissions('settings.write')
  update(@Param('doc') doc: string, @Body() dto: UpdateLegalDto, @CurrentUser() user: AuthUser) {
    return this.svc.update(doc, dto.body, user.id);
  }
}

@Module({ imports: [SettingsModule], controllers: [LegalController], providers: [LegalService] })
export class LegalModule {}
