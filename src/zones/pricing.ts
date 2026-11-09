import { BadRequestException } from '@nestjs/common';
import { Prisma, ServiceKind } from '@prisma/client';
import { EGYPT_GOVERNORATES } from '../common/governorates.js';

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
  const kinds = Object.keys(SERVICE_KIND_FEE_LABEL) as ServiceKind[];
  const out = {} as Record<ServiceKind, number>;
  for (const k of kinds) out[k] = (await currentServiceFee(db, k)).toNumber();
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

export interface Zone {
  governorate: string;
  serviceEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFee: number;
  freeDeliveryOver: number | null;
  deliveryDays: number | null;
  configured: boolean;
}

/** Every governorate with its settings; unconfigured ones are open with no delivery fee. */
export async function allZones(db: Db): Promise<Zone[]> {
  const rows = await db.serviceZone.findMany();
  const byName = new Map(rows.map((r) => [r.governorate, r]));
  const names = [...EGYPT_GOVERNORATES, ...rows.map((r) => r.governorate).filter((g) => !(EGYPT_GOVERNORATES as readonly string[]).includes(g))];
  return names.map((g) => {
    const r = byName.get(g);
    return {
      governorate: g,
      serviceEnabled: r?.serviceEnabled ?? true,
      deliveryEnabled: r?.deliveryEnabled ?? true,
      deliveryFee: r ? r.deliveryFee.toNumber() : 0,
      freeDeliveryOver: r?.freeDeliveryOver != null ? r.freeDeliveryOver.toNumber() : null,
      deliveryDays: r?.deliveryDays ?? null,
      configured: !!r,
    };
  });
}

export async function zoneOf(db: Db, governorate: string): Promise<Zone> {
  const r = await db.serviceZone.findUnique({ where: { governorate } });
  return {
    governorate,
    serviceEnabled: r?.serviceEnabled ?? true,
    deliveryEnabled: r?.deliveryEnabled ?? true,
    deliveryFee: r ? r.deliveryFee.toNumber() : 0,
    freeDeliveryOver: r?.freeDeliveryOver != null ? r.freeDeliveryOver.toNumber() : null,
    deliveryDays: r?.deliveryDays ?? null,
    configured: !!r,
  };
}

/** Rejects a visit booking in a governorate the company doesn't serve yet. */
export async function assertServiceArea(db: Db, governorate: string) {
  const z = await zoneOf(db, governorate);
  if (!z.serviceEnabled) throw new BadRequestException(`للأسف لسه مش بنقدم خدمة الزيارات في محافظة ${governorate}`);
}

export interface DeliveryQuote {
  governorate: string;
  available: boolean;
  fee: number;
  baseFee: number;
  freeOver: number | null;
  /** How much more the customer needs to add to ship free (null when not applicable). */
  remainingForFree: number | null;
  days: number | null;
}

/** Delivery fee for an order of `subtotal` to a governorate (free above the zone's or the global threshold). */
export async function deliveryQuote(db: Db, governorate: string, subtotal: Prisma.Decimal.Value): Promise<DeliveryQuote> {
  const z = await zoneOf(db, governorate);
  const globalFree = Number(await settingValue(db, 'delivery.freeOver'));
  const freeOver = z.freeDeliveryOver ?? (Number.isFinite(globalFree) && globalFree > 0 ? globalFree : null);
  const sub = D(subtotal);
  const free = freeOver != null && sub.gte(freeOver);
  const fee = !z.deliveryEnabled || free ? 0 : z.deliveryFee;
  return {
    governorate,
    available: z.deliveryEnabled,
    fee,
    baseFee: z.deliveryFee,
    freeOver,
    remainingForFree: freeOver != null && !free && z.deliveryFee > 0 ? D(freeOver).minus(sub).toNumber() : null,
    days: z.deliveryDays,
  };
}
