import { BadRequestException } from '@nestjs/common';
import { Prisma, ServiceKind } from '@prisma/client';

type Db = Prisma.TransactionClient;
const D = (n: Prisma.Decimal.Value) => new Prisma.Decimal(n);

export const SERVICE_KIND_FEE_LABEL: Record<ServiceKind, string> = {
  INSTALLATION: 'رسوم التركيب',
  PERIODIC_MAINTENANCE: 'رسوم الصيانة الدورية',
  CARTRIDGE_REPLACEMENT: 'رسوم تغيير الشمعات',
  FAULT_REPORT: 'رسوم معاينة وإصلاح العطل',
};

async function settingValue(db: Db, key: string): Promise<unknown> {
  return (await db.setting.findUnique({ where: { key } }))?.value;
}

/** Current visit fee for a service kind (settings → "fees.<KIND>"). */
export async function currentServiceFee(db: Db, kind: ServiceKind): Promise<Prisma.Decimal> {
  const v = Number(await settingValue(db, `fees.${kind}`));
  return D(Number.isFinite(v) && v > 0 ? v : 0);
}

/** All four visit fees, for the apps and the dashboard. */
export async function serviceFees(db: Db): Promise<Record<ServiceKind, number>> {
  const out = {} as Record<ServiceKind, number>;
  for (const k of Object.keys(SERVICE_KIND_FEE_LABEL) as ServiceKind[]) out[k] = (await currentServiceFee(db, k)).toNumber();
  return out;
}

/** The fee a new visit should carry: devices bought from the store can be installed for free. */
export async function feeForNewRequest(db: Db, kind: ServiceKind, opts: { fromStoreOrder?: boolean } = {}) {
  if (opts.fromStoreOrder && kind === 'INSTALLATION') {
    const v = await settingValue(db, 'fees.freeInstallForStoreDevices');
    if (v === undefined || v === null || v === true || v === 1) return D(0);
  }
  return currentServiceFee(db, kind);
}

/** The visit fee to invoice: the one locked at booking, or today's price for older requests. */
export async function feeToInvoice(db: Db, r: { serviceFee: Prisma.Decimal | null; kind: ServiceKind }) {
  return r.serviceFee ?? (await currentServiceFee(db, r.kind));
}

/** Effective coverage for an address: the area's settings, falling back to its governorate's. */
export interface Zone {
  governorate: string;
  area: string | null;
  serviceEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFee: number;
  freeDeliveryOver: number | null;
  deliveryDays: number | null;
}

/** A governorate that isn't in the managed list (old free-text addresses) is open with no delivery fee. */
export async function zoneOf(db: Db, governorate: string, areaId?: number | null): Promise<Zone> {
  const g = await db.governorate.findUnique({ where: { name: governorate } });
  const a = areaId ? await db.serviceArea.findFirst({ where: { id: areaId, ...(g && { governorateId: g.id }) } }) : null;
  return {
    governorate,
    area: a?.name ?? null,
    serviceEnabled: a?.serviceEnabled ?? g?.serviceEnabled ?? true,
    deliveryEnabled: a?.deliveryEnabled ?? g?.deliveryEnabled ?? true,
    deliveryFee: a?.deliveryFee != null ? a.deliveryFee.toNumber() : g ? g.deliveryFee.toNumber() : 0,
    freeDeliveryOver: g?.freeDeliveryOver != null ? g.freeDeliveryOver.toNumber() : null,
    deliveryDays: a?.deliveryDays ?? g?.deliveryDays ?? null,
  };
}

/** Rejects a visit booking where the company doesn't work yet. */
export async function assertServiceArea(db: Db, governorate: string, areaId?: number | null) {
  const z = await zoneOf(db, governorate, areaId);
  if (!z.serviceEnabled) throw new BadRequestException(`للأسف لسه مش بنقدم خدمة الزيارات في ${z.area ? `منطقة ${z.area}` : `محافظة ${governorate}`}`);
}

export interface DeliveryQuote {
  governorate: string;
  area: string | null;
  available: boolean;
  fee: number;
  baseFee: number;
  freeOver: number | null;
  /** How much more the customer needs to add to ship free (null when not applicable). */
  remainingForFree: number | null;
  days: number | null;
}

/** Delivery fee for an order of `subtotal` to an address (free above the governorate's or the global threshold). */
export async function deliveryQuote(db: Db, governorate: string, subtotal: Prisma.Decimal.Value, areaId?: number | null): Promise<DeliveryQuote> {
  const z = await zoneOf(db, governorate, areaId);
  const globalFree = Number(await settingValue(db, 'delivery.freeOver'));
  const freeOver = z.freeDeliveryOver ?? (Number.isFinite(globalFree) && globalFree > 0 ? globalFree : null);
  const sub = D(subtotal);
  const free = freeOver != null && sub.gte(freeOver);
  const fee = !z.deliveryEnabled || free ? 0 : z.deliveryFee;
  return {
    governorate,
    area: z.area,
    available: z.deliveryEnabled,
    fee,
    baseFee: z.deliveryFee,
    freeOver,
    remainingForFree: freeOver != null && !free && z.deliveryFee > 0 ? D(freeOver).minus(sub).toNumber() : null,
    days: z.deliveryDays,
  };
}

/**
 * Normalises an address before saving: a picked area fixes the governorate and the area text;
 * a typed area that matches one in the list gets linked to it.
 */
export async function resolveAddressArea<T extends { governorate: string; area?: string | null; areaId?: number | null }>(db: Db, dto: T): Promise<T> {
  if (dto.areaId) {
    const a = await db.serviceArea.findUnique({ where: { id: dto.areaId }, include: { governorate: true } });
    if (!a) throw new BadRequestException('المنطقة غير موجودة');
    return { ...dto, governorate: a.governorate.name, area: a.name };
  }
  if (dto.area?.trim()) {
    const match = await db.serviceArea.findFirst({ where: { name: dto.area.trim(), governorate: { name: dto.governorate } } });
    if (match) return { ...dto, areaId: match.id };
  }
  return dto;
}
