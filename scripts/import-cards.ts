/**
 * Imports the client's Excel system (the "سكرتاريه+خدمه العملاء" folder) as it is:
 *   <folder>/اداره خط بحرى.xlsx, اداره خط قبلى.xlsx …  one register per route line (sheet "CV": one row per device)
 *   <folder>/الارشيف/<card>.xlsx                         one card per device: header + history table
 *
 *   npm run import:cards -- <folder>            # dry run: reads everything, prints the report, writes nothing
 *   npm run import:cards -- <folder> --commit   # imports
 *
 * Re-runnable (go-live = run again on the latest files): devices match on the card number (legacyDeviceId),
 * customers on legacyCustomerId / national ID; each device's legacy history, legacy maintenance records,
 * imported cartridges and untouched installment plan are replaced. Anything recorded in the new system is kept.
 *
 * Rules confirmed with the client (2026-12-01):
 *   stage 1 every 3 months; set (1+2+3) every 6; Post Carbon (5) 12; Calcite (6) 24; IR (7) 30;
 *   membrane (4) on salt readings; periodic maintenance / Flow + Forway (stage 0 here) every 6.
 *   On the card, the membrane date is the LAST change; Post C, Calcite, IR and periodic maintenance are NEXT due dates.
 */
import ExcelJS from 'exceljs';
import { Prisma, PrismaClient, ActivityKind, DevicePaymentType } from '@prisma/client';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isValidNationalId, protectNationalId } from '../src/common/national-id.js';

const prisma = new PrismaClient();
const [folder, ...flags] = process.argv.slice(2);
const commit = flags.includes('--commit');
const TODAY = new Date();

// ───────────── Stage rules ─────────────
const STAGES: Record<number, { name: string; months: number | null }> = {
  0: { name: 'صيانة دورية (Flow + Forway)', months: 6 },
  1: { name: 'شمعة المرحلة الأولى', months: 3 },
  2: { name: 'شمعة المرحلة الثانية', months: 6 },
  3: { name: 'شمعة المرحلة الثالثة', months: 6 },
  4: { name: 'ممبرين (المرحلة الرابعة)', months: null },
  5: { name: 'بوست كربون (المرحلة الخامسة)', months: 12 },
  6: { name: 'كالسيت (المرحلة السادسة)', months: 24 },
  7: { name: 'إنفراريد IR (المرحلة السابعة)', months: 30 },
  8: { name: 'المرحلة الثامنة', months: null },
};
/** History keywords that mean a stage was changed (text already normalized with norm()). */
const STAGE_WORDS: Record<number, RegExp> = {
  0: /صيانه ?دوري|فلو|flow|فور ?واي|forway/,
  1: /اولي|طقم/,
  2: /تانيه|ثانيه|طقم/,
  3: /تالته|ثالثه|طقم/,
  4: /رابعه|ممبر/,
  5: /خامسه|بوست|post/,
  6: /سادسه|كالسيت|كالسايد|calc/,
  7: /سابعه|انفرا|\bir\b|اي ار/,
  8: /ثامنه|تامنه|uv|يو في/,
};

// ───────────── Text helpers ─────────────
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const digits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
/** Loose Arabic normalization for matching (not for display). */
function norm(s: string) {
  return digits(s)
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[ـً-ْ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
const clean = (s: unknown) => (s == null ? '' : String(s).replace(/\s+/g, ' ').trim());
const addMonths = (d: Date, m: number) => {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + m);
  return r;
};

type Cell = string | number | Date | null;
function cell(v: ExcelJS.CellValue): Cell {
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('error' in v) return null;
    if ('result' in v) return cell(v.result as ExcelJS.CellValue);
    if ('richText' in v) return v.richText.map((t) => t.text).join('');
    if ('text' in v) return cell(v.text as ExcelJS.CellValue);
    return null;
  }
  if (typeof v === 'boolean') return String(v);
  return v as string | number;
}

/** Excel date cell / serial / "15/10/2015" → Date (UTC midnight), or null. */
function toDate(v: Cell): Date | null {
  if (v instanceof Date) return isNaN(+v) ? null : v;
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 86_400_000);
  if (typeof v === 'string') {
    const m = digits(v).match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) {
      const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
      if (d.getUTCDate() === +m[1]) return d;
    }
  }
  return null;
}
const plausible = (d: Date | null) =>
  !!d && d.getUTCFullYear() >= 2005 && d.getTime() <= TODAY.getTime() + 400 * 86_400_000;

function phonesIn(text: string): { mobiles: string[]; nationalIds: string[]; others: string[] } {
  const mobiles: string[] = [];
  const nationalIds: string[] = [];
  const others: string[] = [];
  for (const run of digits(text).match(/\d+/g) ?? []) {
    if (/^[23]\d{13}$/.test(run)) { nationalIds.push(run); continue; }
    const found = run.match(/01[0125]\d{8}/g) ?? (/^1[0125]\d{8}$/.test(run) ? ['0' + run] : []);
    if (found.length) mobiles.push(...found);
    else if (run.length >= 7) others.push(run);
  }
  return { mobiles, nationalIds, others };
}

/** "أ 1" / "ا4" / "ب2" → "أ 1"; anything else as written. */
function legacyCode(raw: unknown) {
  const s = clean(raw);
  const m = digits(s).match(/^([اأإبجج])\s*(\d)$/);
  if (!m) return s || null;
  return `${'اأإ'.includes(m[1]) ? 'أ' : m[1]} ${m[2]}`;
}

const GOVERNORATE: [RegExp, string][] = [
  [/غردق|سفاجا|قصير|مرسي علم|البحر الاحمر/, 'البحر الأحمر'],
  [/سوهاج|جرجا|البلينا|طهطا/, 'سوهاج'],
  [/اقصر|اسنا|ارمنت|طيبه/, 'الأقصر'],
  [/ادفو|اسوان|كوم امبو|دراو/, 'أسوان'],
];
const governorateOf = (city: string) => GOVERNORATE.find(([re]) => re.test(norm(city)))?.[1] ?? 'قنا';

function activityKind(status: string): ActivityKind {
  const s = norm(status).replace(/\s/g, '');
  if (s.startsWith('متابع')) return 'FOLLOW_UP';
  if (s.startsWith('تحصيل')) return 'COLLECTION';
  if (s.startsWith('شكو')) return 'COMPLAINT';
  if (s.startsWith('انتظار')) return 'WAITING';
  if (s.startsWith('عرض') || s.startsWith('عروض')) return 'OFFER';
  if (s.startsWith('تركيب')) return 'INSTALLATION';
  if (s.startsWith('صيان')) return 'MAINTENANCE';
  if (s.startsWith('تعاقد')) return 'CONTRACT';
  if (s.includes('بلاك') || s.includes('black')) return 'BLACKLIST';
  if (s.startsWith('رفض')) return 'REJECTED';
  return 'NOTE';
}

/**
 * Payment terms as the office writes them → down payment + installments. Returns null when they are not installments.
 *   "400+6*175"        down 400, 6 × 175
 *   "(100+750)4*250"   down 850 (in brackets), 4 × 250;  "1650(650)3*350": 1650 is the price, 650 the down payment
 *   "200+1550"         paid in two payments: down 200, then 1 × 1550
 */
function parseTerms(raw: string) {
  let s = digits(raw).replace(/\s/g, '').replace(/[×xX]/g, '*').replace(/_/g, '+').replace(/\++/g, '+').replace(/\.$/, '');
  s = s.replace(/^\d+(?=\()/, '').replace(/\)(?=\d)/, ')+').replace(/[()]/g, '');
  if (!/^\d+(\.\d+)?([+*]\d+(\.\d+)?)*$/.test(s)) return null;
  if (!s.includes('*')) {
    const [down, ...rest] = s.split('+').map(Number);
    return rest.length ? { down, parts: rest.map((amount) => ({ count: 1, amount })) } : null;
  }
  let down = 0;
  const parts: { count: number; amount: number }[] = [];
  for (const term of s.split('+')) {
    if (!term.includes('*')) { down += +term; continue; }
    const [a, b] = term.split('*').map(Number);
    // "6*175" (count first) is the usual way; "175*6" happens too — the count is the small one.
    const [count, amount] = a <= b ? [a, b] : [b, a];
    if (count > 0 && count <= 60) parts.push({ count, amount });
  }
  return parts.length ? { down, parts } : null;
}

// ───────────── Reading the files ─────────────
type RegisterRow = {
  line: string; card: string; contract: string; code: string | null; name: string;
  city: string; village: string; area: string; contractedAt: Date | null; installedAt: Date | null;
  device: string; payment: string;
};
type HistoryRow = { at: Date; text: string; status: string; staff: string; amount: number | null; dateFixed: boolean };
type Card = { header: Map<string, Cell>; history: HistoryRow[]; file: string };

async function readRegister(path: string, line: string): Promise<RegisterRow[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  const ws = wb.getWorksheet('CV');
  if (!ws) throw new Error(`No "CV" sheet in ${path}`);
  const rows: RegisterRow[] = [];
  ws.eachRow((row, i) => {
    if (i === 1) return;
    const c = (n: number) => cell(row.getCell(n).value);
    const card = clean(c(1));
    if (!card) return;
    rows.push({
      line, card, contract: clean(c(2)), code: legacyCode(c(3)), name: clean(c(4)),
      city: clean(c(5)), village: clean(c(6)), area: clean(c(7)),
      contractedAt: toDate(c(8)), installedAt: toDate(c(9)), device: clean(c(10)), payment: clean(c(11)),
    });
  });
  return rows;
}

async function readCard(path: string): Promise<Card> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  const ws = wb.worksheets[0];
  const header = new Map<string, Cell>();
  let start = 0;
  for (let i = 1; i <= Math.min(ws.rowCount, 15); i++) {
    const row = ws.getRow(i);
    const a = clean(cell(row.getCell(1).value));
    if (norm(a).replace(/\s/g, '') === 'التاريخ') { start = i + 1; break; }
    if (a) header.set(norm(a).replace(/\s/g, ''), cell(row.getCell(2).value));
    const c = clean(cell(row.getCell(3).value));
    if (c) header.set(norm(c).replace(/\s/g, ''), cell(row.getCell(4).value));
  }
  if (!start) start = 11;
  const history: HistoryRow[] = [];
  let last: Date | null = null;
  for (let i = start; i <= ws.rowCount; i++) {
    const row = ws.getRow(i);
    const rawDate = cell(row.getCell(1).value);
    const text = clean(cell(row.getCell(2).value) instanceof Date ? (cell(row.getCell(2).value) as Date).toISOString().slice(0, 10) : cell(row.getCell(2).value));
    if (!text) continue;
    let at = toDate(rawDate);
    let dateFixed = false;
    if (!plausible(at)) {
      dateFixed = rawDate != null;
      at = last;
    }
    const amountCell = cell(row.getCell(5).value);
    let amount: number | null = null;
    let note = '';
    if (typeof amountCell === 'number') amount = amountCell;
    else if (amountCell != null && clean(amountCell)) {
      const s = digits(clean(amountCell)).replace(/\s/g, '');
      if (/^\d+(\.\d+)?(\+\d+(\.\d+)?)*$/.test(s)) amount = s.split('+').reduce((t, x) => t + Number(x), 0);
      else note = ` (المبلغ: ${clean(amountCell)})`;
    }
    history.push({
      at: at as Date, // null resolved below (rows before the first dated row)
      text: text + note + (dateFixed ? ` [التاريخ في الكارت: ${rawDate instanceof Date ? rawDate.toISOString().slice(0, 10) : clean(rawDate)}]` : ''),
      status: clean(cell(row.getCell(3).value)),
      staff: clean(cell(row.getCell(4).value)),
      amount: amount != null && amount > 0 && amount < 1_000_000 ? amount : null,
      dateFixed,
    });
    if (at) last = at;
  }
  return { header, history, file: path };
}

/** Header value by label; labels are normalized and have no spaces. */
function h(card: Card | undefined, ...tests: ((label: string) => boolean)[]): Cell {
  if (!card) return null;
  for (const t of tests) for (const [k, v] of card.header) if (t(k) && v != null && clean(v)) return v;
  return null;
}
const is = (x: string) => (k: string) => k === x;
const starts = (x: string) => (k: string) => k.startsWith(x);
const has = (x: string) => (k: string) => k.includes(x);

/** Latest date among header cells whose label matches (e.g. "تاريخ الممبرين 1/2"). */
function hDate(card: Card | undefined, test: (label: string) => boolean): Date | null {
  if (!card) return null;
  let best: Date | null = null;
  for (const [k, v] of card.header) {
    const d = test(k) ? toDate(v) : null;
    if (plausible(d) && (!best || d! > best)) best = d;
  }
  return best;
}

// ───────────── Building the import plan ─────────────
type DevicePlan = {
  reg: RegisterRow; card?: Card; phones: string[]; others: string[]; nationalId?: string;
  stageCount: number | null;
};

async function main() {
  if (!folder || !existsSync(folder)) throw new Error('Usage: npm run import:cards -- <folder> [--commit]');
  const report = {
    mode: commit ? 'commit' : 'dry-run',
    registers: {} as Record<string, number>,
    duplicateCardsInRegisters: [] as string[],
    cardsMissing: [] as string[],
    conflictCopiesResolved: 0,
    archiveCardsNotInRegisters: 0,
    customers: 0, devices: 0, historyRows: 0, historyDatesFixed: 0, maintenanceRecords: 0, tdsReadings: 0,
    devicesWithoutPhone: [] as string[], customersWithoutPhone: 0, nationalIds: 0, invalidNationalIds: 0,
    blacklisted: 0, external: 0,
    payment: { CASH: 0, INSTALLMENTS: 0, FOLLOW_UP_CARD: 0, unknown: 0 } as Record<string, number>,
    installmentPlans: 0, installmentsAssumedPaid: 0, installmentsOverdueUnpaid: 0,
    plansWithOverdueByInstallYear: {} as Record<number, number>, plansByPaidShare: { all: 0, some: 0, none: 0 }, unparsedInstallmentTerms: [] as string[],
    attachedToExistingCustomers: [] as string[],
    customersCreated: 0, customersUpdated: 0, devicesCreated: 0, devicesUpdated: 0, emptyLegacyCustomersRemoved: 0,
  };

  // Registers
  const registers = readdirSync(folder).filter((f) => /^اداره خط .+\.xlsx$/.test(f) && !f.startsWith('~$'));
  if (!registers.length) throw new Error(`No "اداره خط ….xlsx" register in ${folder}`);
  const rows: RegisterRow[] = [];
  const seen = new Set<string>();
  for (const f of registers) {
    const line = f.replace(/^اداره خط /, '').replace(/\.xlsx$/, '').replace(/ى$/, 'ي').trim();
    const r = await readRegister(join(folder, f), line);
    report.registers[line] = r.length;
    for (const row of r) {
      if (seen.has(row.card)) { report.duplicateCardsInRegisters.push(row.card); continue; }
      seen.add(row.card);
      rows.push(row);
    }
  }

  // Cards (a "[Conflict]" copy wins when it has more history)
  const archive = join(folder, 'الارشيف');
  const files = new Map<string, string[]>();
  for (const f of readdirSync(archive)) {
    const m = f.match(/^(\d+)(\[Conflict\])?\.xlsx$/);
    if (m) files.set(m[1], [...(files.get(m[1]) ?? []), join(archive, f)]);
  }
  report.archiveCardsNotInRegisters = [...files.keys()].filter((k) => !seen.has(k)).length;

  const plans: DevicePlan[] = [];
  let n = 0;
  for (const reg of rows) {
    if (++n % 200 === 0) process.stdout.write(`  reading cards ${n}/${rows.length}\r`);
    let card: Card | undefined;
    for (const path of files.get(reg.card) ?? []) {
      const c = await readCard(path).catch(() => undefined);
      if (c && (!card || c.history.length > card.history.length)) {
        if (card) report.conflictCopiesResolved++;
        card = c;
      }
    }
    if (!card) report.cardsMissing.push(reg.card);
    // Rows before the first dated row take the contract / install date.
    const fallback = reg.contractedAt ?? reg.installedAt ?? TODAY;
    for (const r of card?.history ?? []) if (!r.at) r.at = fallback;
    report.historyDatesFixed += card?.history.filter((r) => r.dateFixed).length ?? 0;

    const contact = phonesIn(`${clean(h(card, is('التليفون'), has('تليفون')))} ${clean(h(card, is('البطاقه')))}`);
    const nid = contact.nationalIds.find(isValidNationalId);
    if (contact.nationalIds.length && !nid) report.invalidNationalIds++;
    const stageCount = Number(digits(reg.device).match(/(\d)\s*مراحل/)?.[1] ?? digits(clean(h(card, is('الجهاز')))).match(/(\d)\s*مراحل/)?.[1]) || null;
    plans.push({ reg, card, phones: [...new Set(contact.mobiles)], others: contact.others, nationalId: nid, stageCount });
  }
  process.stdout.write('\n');

  // Group devices into customers: same national ID, or same name + same mobile (union-find).
  const parent = plans.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map<string, number>();
  plans.forEach((p, i) => {
    const name = norm(p.reg.name || clean(h(p.card, starts('اسمالعميل'))));
    const keys = [
      ...(p.nationalId ? [`N${p.nationalId}`] : []),
      ...p.phones.map((ph) => `P${name}|${ph}`),
      ...(p.phones.length || p.nationalId ? [] : [`V${name}|${norm(p.reg.village)}`]),
    ];
    for (const k of keys) {
      const j = owner.get(k);
      if (j === undefined) owner.set(k, i);
      else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, DevicePlan[]>();
  plans.forEach((p, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), p]));
  report.customers = groups.size;
  report.devices = plans.length;

  // Stage products (created once; prices are edited later in the dashboard)
  const stageProduct = new Map<number, number>();
  if (commit) {
    const line = await prisma.businessLine.findFirst({ orderBy: { id: 'asc' } });
    if (!line) throw new Error('No business line in the database — run the seed first');
    for (const [stage, s] of Object.entries(STAGES)) {
      const sku = `STAGE-${stage}`;
      const p = await prisma.product.upsert({
        where: { sku },
        update: { stage: +stage },
        create: {
          sku, businessLineId: line.id, type: 'CARTRIDGE', nameAr: s.name, price: 0, stage: +stage, isSoldOnline: false,
          replacementIntervalDays: s.months ? Math.round(s.months * 30.44) : null,
        },
      });
      stageProduct.set(+stage, p.id);
    }
  }

  const hmacKey = process.env.NATIONAL_ID_HMAC_KEY;
  const encKey = process.env.NATIONAL_ID_ENC_KEY;
  if (commit && (!hmacKey || !encKey)) throw new Error('NATIONAL_ID_HMAC_KEY / NATIONAL_ID_ENC_KEY missing (run with --env-file=.env)');
  const batch = commit ? await prisma.legacyImportBatch.create({ data: { source: `cards:${folder}` } }) : null;
  const touchedCustomerIds = new Set<number>();

  let g = 0;
  for (const devices of groups.values()) {
    if (++g % 100 === 0) process.stdout.write(`  ${commit ? 'importing' : 'checking'} customers ${g}/${groups.size}\r`);
    devices.sort((a, b) => Number(a.reg.card) - Number(b.reg.card));
    const first = devices[0];
    const legacyCustomerId = `card-${first.reg.card}`;
    const phones = [...new Set(devices.flatMap((d) => d.phones))];
    const others = [...new Set(devices.flatMap((d) => d.others))];
    const nationalId = devices.find((d) => d.nationalId)?.nationalId;
    const name = first.reg.name || clean(h(first.card, starts('اسمالعميل'))).replace(/[\d/]+.*$/, '').trim() || `عميل كارت ${first.reg.card}`;
    const blacklistRow = devices.flatMap((d) => d.card?.history ?? []).filter((r) => activityKind(r.status) === 'BLACKLIST').at(-1);
    const blacklisted = !!blacklistRow || devices.some((d) => /black|بلاك/i.test(d.reg.payment));
    if (blacklisted) report.blacklisted++;
    if (nationalId) report.nationalIds++;
    if (!phones.length) report.customersWithoutPhone++;
    for (const d of devices) if (!d.phones.length) report.devicesWithoutPhone.push(d.reg.card);

    const deviceData = devices.map((d) => buildDevice(d, report));
    if (!commit) continue;

    await prisma.$transaction(async (tx) => {
      const idFields = nationalId ? protectNationalId(nationalId, hmacKey!, encKey!) : null;
      let customer = await tx.customer.findUnique({ where: { legacyCustomerId } });
      if (!customer && idFields) {
        customer = await tx.customer.findUnique({ where: { nationalIdHash: idFields.nationalIdHash } });
        if (customer && !customer.legacyCustomerId) report.attachedToExistingCustomers.push(`${legacyCustomerId} → customer ${customer.id}`);
      }
      const notes = [
        others.length ? `أرقام أخرى من الكارت: ${others.join(' - ')}` : '',
        phones.length > 2 ? `موبايلات إضافية: ${phones.slice(2).join(' - ')}` : '',
      ].filter(Boolean).join('\n') || null;
      const base = {
        phone: phones[0] ?? '', altPhone: phones[1] ?? null, notes,
        isBlacklisted: blacklisted, blacklistReason: blacklisted ? (blacklistRow?.text.slice(0, 190) ?? 'Black list في سجل الإكسل') : null,
      };
      if (customer) {
        customer = await tx.customer.update({
          where: { id: customer.id },
          data: {
            ...(customer.userId ? { altPhone: customer.altPhone ?? phones.find((p) => p !== customer!.phone) ?? null } : { ...base, name }),
            legacyCustomerId: customer.legacyCustomerId ?? legacyCustomerId,
            isBlacklisted: base.isBlacklisted, blacklistReason: base.blacklistReason,
            ...(idFields && !customer.nationalIdHash ? idFields : {}),
          },
        });
        report.customersUpdated++;
      } else {
        customer = await tx.customer.create({ data: { legacyCustomerId, name, ...base, ...(idFields ?? {}) } });
        report.customersCreated++;
      }
      touchedCustomerIds.add(customer.id);

      for (const d of deviceData) await saveDevice(tx, customer.id, d, stageProduct, report);
    }, { timeout: 120_000, maxWait: 30_000 });
  }
  process.stdout.write('\n');

  if (commit) {
    // Legacy customers left without devices after a regrouping (and never used in the new system).
    const empty = await prisma.customer.findMany({
      where: {
        legacyCustomerId: { startsWith: 'card-' }, userId: null, id: { notIn: [...touchedCustomerIds] },
        devices: { none: {} }, serviceRequests: { none: {} }, orders: { none: {} }, invoices: { none: {} },
      },
      select: { id: true },
    });
    for (const c of empty) {
      await prisma.$transaction([
        prisma.customerActivity.deleteMany({ where: { customerId: c.id } }),
        prisma.address.deleteMany({ where: { customerId: c.id } }),
        prisma.customer.delete({ where: { id: c.id } }),
      ]);
    }
    report.emptyLegacyCustomersRemoved = empty.length;
    await prisma.legacyImportBatch.update({
      where: { id: batch!.id },
      data: { finishedAt: new Date(), stats: summary(report) as Prisma.InputJsonValue, errors: { cardsMissing: report.cardsMissing, unparsedInstallmentTerms: report.unparsedInstallmentTerms } },
    });
  }

  const out = join(folder, 'import-report.json');
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(`\n${commit ? 'IMPORT DONE' : 'DRY RUN (nothing written — add --commit to import)'}: ${folder}`);
  console.table(summary(report));
  console.log(`Full report (card numbers to review): ${out}`);
}

function summary(r: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? v.length : v && typeof v === 'object' ? JSON.stringify(v) : v]));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Report = Record<string, any>;

// ───────────── One device ─────────────
type InstRow = { seq: number; dueAt: Date; amount: number; paidAmount: number; paidAt: Date | null; assumed: boolean };
type BuiltDevice = ReturnType<typeof buildDevice>;

function buildDevice(d: DevicePlan, report: Report) {
  const { reg, card } = d;
  const installedAt = reg.installedAt ?? toDate(h(card, is('تاريخالتركيب'))) ?? reg.contractedAt;
  const contractedAt = reg.contractedAt ?? toDate(h(card, is('تاريخالتعاقد')));
  const termsText = reg.payment || clean(h(card, is('نظامالدفع')));
  const isExternal = /خارج/.test(reg.contract) || /خارج/.test(termsText);
  const terms = parseTerms(termsText);
  const paymentType: DevicePaymentType | null =
    terms ? 'INSTALLMENTS'
    : /كاش|cash/i.test(termsText) || /^\d+$/.test(digits(termsText)) ? 'CASH'
    : /متابع|خارج/.test(termsText) || isExternal ? 'FOLLOW_UP_CARD'
    : null;
  report.payment[paymentType ?? 'unknown']++;
  if (isExternal) report.external++;
  if (!terms && /[*×]/.test(termsText)) report.unparsedInstallmentTerms.push(`${reg.card}: ${termsText}`);

  const stagesTxt = reg.device || clean(h(card, is('الجهاز')));
  const brand = clean(h(card, is('اسمالجهاز')));
  const priceCell = h(card, is('ثمنالجهاز'));
  const price = typeof priceCell === 'number' ? priceCell : Number(digits(clean(priceCell))) || null;

  // History → activities, legacy visits (with salt readings) and the last change of every stage.
  const history = card?.history ?? [];
  const activities = history.map((r) => ({
    occurredAt: r.at, kind: activityKind(r.status), text: r.text, amount: r.amount,
    staffName: r.staff ? r.staff.slice(0, 80) : null,
  }));
  report.historyRows += activities.length;
  const visits: { at: Date; text: string; tdsIn: number | null; tdsOut: number | null }[] = [];
  const lastChange: Record<number, Date> = {};
  for (const r of history) {
    const t = norm(r.text);
    const tds = t.match(/(?:الاملاح|املاح|tds)\D{0,15}?(\d{1,4})\s*(?:من|\/|-)\s*(\d{1,4})/);
    const done = /(^| )تم /.test(` ${t}`) && /تغير|تغيير|غير|تركيب|صيانه|ركب/.test(t) && !/اتصال|اتصل|لم يتم|مش |رفض|اجل/.test(t);
    if (done || tds) {
      visits.push({ at: r.at, text: r.text, tdsOut: tds ? +tds[1] : null, tdsIn: tds ? +tds[2] : null });
      if (tds) report.tdsReadings++;
    }
    if (done) for (const [s, re] of Object.entries(STAGE_WORDS)) if (re.test(t) && (!lastChange[+s] || r.at > lastChange[+s])) lastChange[+s] = r.at;
  }
  report.maintenanceRecords += visits.length;

  // Card header dates: membrane = last change; Post C / Calcite / IR / periodic = next due.
  const headerNext: Record<number, Date | null> = {
    0: hDate(card, (k) => k.includes('صيانهدوري')),
    5: hDate(card, (k) => k.startsWith('post')),
    6: hDate(card, (k) => /^cal[cs]/.test(k)),
    7: hDate(card, is('ir')),
  };
  const membrane = hDate(card, has('ممبرين'));
  const base = installedAt;
  const cartridges: { stage: number; installedAt: Date; nextDueAt: Date | null }[] = [];
  const maxStage = d.stageCount ?? 7;
  for (const [sKey, s] of Object.entries(STAGES)) {
    const stage = +sKey;
    if (stage > maxStage && !headerNext[stage] && !lastChange[stage]) continue;
    const fromHeader = stage === 4 ? membrane : headerNext[stage] && s.months ? addMonths(headerNext[stage]!, -s.months) : null;
    const candidates = [fromHeader, lastChange[stage], base].filter((x): x is Date => !!x);
    if (!candidates.length) continue;
    const at = new Date(Math.max(...candidates.map((x) => +x)));
    cartridges.push({ stage, installedAt: at, nextDueAt: s.months ? addMonths(at, s.months) : null });
  }

  // Installments: monthly from the install date; collections in the history pay them in order.
  let installment: { total: number; down: number; count: number; amount: number; startsAt: Date; rows: InstRow[] } | null = null;
  if (terms && installedAt) {
    const rows: InstRow[] = [];
    let seq = 0;
    for (const p of terms.parts) for (let i = 0; i < p.count; i++) { seq++; rows.push({ seq, dueAt: addMonths(installedAt, seq), amount: p.amount, paidAmount: 0, paidAt: null, assumed: false }); }
    for (const c of history.filter((r) => activityKind(r.status) === 'COLLECTION' && r.amount)) {
      let left = c.amount!;
      for (const row of rows) {
        if (left <= 0) break;
        const take = Math.min(left, row.amount - row.paidAmount);
        if (take <= 0) continue;
        row.paidAmount += take; left -= take;
        if (row.paidAmount >= row.amount) row.paidAt = c.at;
      }
    }
    // The Excel often logs a collection without its amount. Old installments (due over a year ago) that the
    // history cannot show as paid are taken as paid and labelled so (almost all of them are 2011–2020 contracts).
    const assumeBefore = addMonths(TODAY, -12);
    for (const row of rows) {
      if (row.paidAmount < row.amount && row.dueAt < assumeBefore) {
        row.paidAmount = row.amount;
        row.assumed = true;
        report.installmentsAssumedPaid++;
      }
    }
    const instTotal = rows.reduce((t, r) => t + r.amount, 0);
    installment = { total: terms.down + instTotal, down: terms.down, count: rows.length, amount: terms.parts[0].amount, startsAt: installedAt, rows };
    report.installmentPlans++;
    const overdue = rows.filter((r) => r.paidAmount < r.amount && r.dueAt < TODAY);
    report.installmentsOverdueUnpaid += overdue.length;
    if (overdue.length) {
      const y = installedAt.getUTCFullYear();
      report.plansWithOverdueByInstallYear[y] = (report.plansWithOverdueByInstallYear[y] ?? 0) + 1;
    }
    const paidRows = rows.filter((r) => r.paidAmount >= r.amount).length;
    report.plansByPaidShare[paidRows === rows.length ? 'all' : paidRows === 0 ? 'none' : 'some']++;
  }

  const addressText = clean(h(card, is('العنوان')));
  return {
    card: reg.card,
    address: { governorate: governorateOf(reg.city), city: reg.city || 'غير محدد', area: reg.village || null, street: reg.area || null, details: addressText || null },
    device: {
      modelName: [brand, stagesTxt].filter(Boolean).join(' ').slice(0, 190) || 'جهاز من النظام القديم',
      line: reg.line.slice(0, 20), contractNumber: /\d/.test(reg.contract) ? reg.contract.slice(0, 30) : null,
      legacyCode: reg.code?.slice(0, 10) ?? null, isExternal, contractedAt, installedAt, price, paymentType,
      paymentTerms: termsText.slice(0, 120) || null, salesRep: clean(h(card, starts('اسمالمن'), starts('اسمالند'))).slice(0, 80) || null,
      offer: clean(h(card, is('العروض'))).slice(0, 255) || null,
      notes: [clean(h(card, is('الوظيفه'))), clean(h(card, is('ملاحظات')))].filter(Boolean).join('\n') || null,
    },
    activities, visits, cartridges, installment,
  };
}

async function saveDevice(tx: Prisma.TransactionClient, customerId: number, d: BuiltDevice, stageProduct: Map<number, number>, report: Report) {
  const existingAddr = await tx.address.findFirst({
    where: { customerId, archivedAt: null, city: d.address.city, area: d.address.area, street: d.address.street, details: d.address.details },
  });
  const address = existingAddr ?? await tx.address.create({
    data: { customerId, ...d.address, isDefault: (await tx.address.count({ where: { customerId, archivedAt: null } })) === 0 },
  });

  const nextMaintenanceAt = d.cartridges.map((c) => c.nextDueAt).filter((x): x is Date => !!x).sort((a, b) => +a - +b)[0] ?? null;
  const existing = await tx.customerDevice.findUnique({ where: { legacyDeviceId: d.card } });
  const data = { customerId, addressId: address.id, ...d.device, price: d.device.price ?? null };
  const device = existing
    ? await tx.customerDevice.update({ where: { id: existing.id }, data: { ...data, ...(await hasNewVisits(tx, existing.id) ? {} : { nextMaintenanceAt }) } })
    : await tx.customerDevice.create({ data: { ...data, legacyDeviceId: d.card, nextMaintenanceAt } });
  report[existing ? 'devicesUpdated' : 'devicesCreated']++;

  // Replace what a previous run imported; keep what the new system recorded.
  const legacyRecords = (await tx.maintenanceRecord.findMany({ where: { deviceId: device.id, isLegacy: true, serviceRequestId: null }, select: { id: true } })).map((r) => r.id);
  await tx.deviceCartridge.deleteMany({ where: { deviceId: device.id, OR: [{ maintenanceRecordId: null }, { maintenanceRecordId: { in: legacyRecords } }] } });
  await tx.maintenanceRecord.deleteMany({ where: { id: { in: legacyRecords } } });
  await tx.customerActivity.deleteMany({ where: { deviceId: device.id, isLegacy: true } });

  for (let i = 0; i < d.activities.length; i += 1000) {
    await tx.customerActivity.createMany({
      data: d.activities.slice(i, i + 1000).map((a) => ({ ...a, customerId, deviceId: device.id, isLegacy: true })),
    });
  }
  // Last contact on the card (a newer one recorded in the new system is kept).
  const lastAt = d.activities.reduce<Date | null>((m, a) => (!m || a.occurredAt > m ? a.occurredAt : m), null);
  if (lastAt) {
    await tx.$executeRaw`UPDATE customer_devices SET lastActivityAt = GREATEST(COALESCE(lastActivityAt, ${lastAt}), ${lastAt}) WHERE id = ${device.id}`;
  }
  if (d.visits.length) {
    await tx.maintenanceRecord.createMany({
      data: d.visits.map((v) => ({ deviceId: device.id, performedAt: v.at, notes: v.text, tdsIn: v.tdsIn, tdsOut: v.tdsOut, isLegacy: true })),
    });
  }
  // Stages already changed through the new system keep their newer row.
  const live = new Set((await tx.deviceCartridge.findMany({ where: { deviceId: device.id, removedAt: null }, select: { stage: true } })).map((c) => c.stage));
  await tx.deviceCartridge.createMany({
    data: d.cartridges.filter((c) => !live.has(c.stage)).map((c) => ({ deviceId: device.id, productId: stageProduct.get(c.stage), ...c })),
  });

  if (d.installment) {
    const plan = await tx.installmentPlan.findUnique({ where: { deviceId: device.id }, include: { installments: { where: { paymentId: { not: null } }, select: { id: true } } } });
    if (!plan || !plan.installments.length) {
      if (plan) await tx.installmentPlan.delete({ where: { id: plan.id } });
      const i = d.installment;
      await tx.installmentPlan.create({
        data: {
          deviceId: device.id, total: i.total, downPayment: i.down, installmentCount: i.count, installmentAmount: i.amount, startsAt: i.startsAt,
          installments: {
            create: i.rows.map(({ assumed, ...r }) => ({
              ...r,
              note: assumed ? 'قسط قديم: مسدد غالباً ومبلغه غير مسجل في الإكسل' : r.paidAmount ? 'محسوب من سجل التحصيل في الإكسل' : null,
            })),
          },
        },
      });
    }
  }
}

async function hasNewVisits(tx: Prisma.TransactionClient, deviceId: number) {
  return (await tx.maintenanceRecord.count({ where: { deviceId, isLegacy: false } })) > 0;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
