import { Controller, Get, Injectable, Logger, Module, Query, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsLatitude, IsLongitude } from 'class-validator';
import { matchGovernorate } from '../common/governorates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { Public } from '../common/auth.decorators.js';

class ReverseQuery {
  @Type(() => Number) @IsLatitude() lat: number;
  @Type(() => Number) @IsLongitude() lng: number;
}

export interface ReverseResult { governorate: string | null; city: string | null; area: string | null; street: string | null }

/**
 * Turns a map point into an address via OpenStreetMap's Nominatim. Requests go through the server so the
 * usage policy is respected: an identifying user agent, at most one request per second, and caching.
 */
@Injectable()
export class GeoService {
  private readonly log = new Logger(GeoService.name);
  private readonly cache = new Map<string, ReverseResult>();
  private queue: Promise<unknown> = Promise.resolve();
  private last = 0;

  reverse(lat: number, lng: number): Promise<ReverseResult> {
    const key = `${lat.toFixed(4)},${lng.toFixed(4)}`; // ~11 m
    const hit = this.cache.get(key);
    if (hit) return Promise.resolve(hit);
    const run = this.queue.then(async () => {
      const wait = 1100 - (Date.now() - this.last);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      return this.fetch(lat, lng);
    });
    this.queue = run.catch(() => undefined);
    return run.then((r) => {
      if (this.cache.size > 2000) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, r);
      return r;
    });
  }

  private async fetch(lat: number, lng: number): Promise<ReverseResult> {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=ar&lat=${lat}&lon=${lng}`;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'SpringServiceApp/1.0 (water filter service; https://spring-back.nodeteam.site)' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const a = ((await res.json()) as { address?: Record<string, string> }).address ?? {};
      const street = [a.road ?? a.pedestrian ?? a.street, a.house_number].filter(Boolean).join(' ') || null;
      return {
        governorate: matchGovernorate(a.state ?? a.province ?? a.governorate) ?? matchGovernorate(a.city),
        city: a.city ?? a.town ?? a.village ?? a.county ?? a.city_district ?? null,
        area: a.suburb ?? a.neighbourhood ?? a.quarter ?? a.city_district ?? null,
        street,
      };
    } catch (e) {
      this.log.warn(`reverse geocode failed: ${(e as Error).message}`);
      throw new ServiceUnavailableException('تعذّر تحديد العنوان من الخريطة، اكتبه يدوياً');
    }
  }
}

@ApiTags('geo')
@Controller('geo')
export class GeoController {
  constructor(private readonly geo: GeoService, private readonly prisma: PrismaService) {}

  /** Active governorates (managed from the dashboard) for address forms. */
  @Public()
  @Get('governorates')
  async governorates() {
    return (await this.prisma.governorate.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { name: true } })).map((g) => g.name);
  }

  /** Address fields for a map point (any signed-in user: customer, technician, office). */
  @ApiBearerAuth()
  @Get('reverse')
  reverse(@Query() q: ReverseQuery) {
    return this.geo.reverse(q.lat, q.lng);
  }
}

@Module({ controllers: [GeoController], providers: [GeoService] })
export class GeoModule {}
