/**
 * Imports customers and their devices from the old system (CSV, UTF-8; save Excel as "CSV UTF-8").
 * One row per device; a customer with several devices repeats its customer columns.
 * Columns: see scripts/legacy-template.csv.
 *
 *   npm run import:legacy -- path/to/file.csv            # dry run: validates and prints a report, writes nothing
 *   npm run import:legacy -- path/to/file.csv --commit   # imports
 *
 * Safe to re-run: customers match on legacy_customer_id, devices on legacy_device_id (or serial number),
 * so a second run updates instead of duplicating. When the customer later signs up in the app with the same
 * mobile number, their account links to this record automatically.
 */
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';

const prisma = new PrismaClient();
const [file, ...flags] = process.argv.slice(2);
const commit = flags.includes('--commit');

/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** "+20 101 234 5678" / "201012345678" / "1012345678" → "01012345678" */
function normalizePhone(raw: string): string | null {
  let d = raw.replace(/[^\d]/g, '');
  if (d.startsWith('0020')) d = d.slice(4);
  if (d.startsWith('20') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith('1')) d = '0' + d;
  return /^01[0125]\d{8}$/.test(d) ? d : null;
}

function parseDate(raw: string): Date | null | 'invalid' {
  const v = raw.trim();
  if (!v) return null;
  // Accept YYYY-MM-DD and DD/MM/YYYY. Reject impossible dates instead of letting JS roll them over (32/13 → next year).
  const dmy = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  const ymd = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const [y, mo, da] = dmy ? [+dmy[3], +dmy[2], +dmy[1]] : ymd ? [+ymd[1], +ymd[2], +ymd[3]] : [NaN, NaN, NaN];
  const d = new Date(Date.UTC(y, mo - 1, da));
  return d.getUTCFullYear() === y && d.getUTCMonth() === mo - 1 && d.getUTCDate() === da ? d : 'invalid';
}

type Row = Record<string, string>;

async function main() {
  if (!file) throw new Error('Usage: npm run import:legacy -- <file.csv> [--commit]');
  const text = readFileSync(file, 'utf8').replace(/^﻿/, '');
  const [header, ...body] = parseCsv(text);
  const cols = header.map((h) => h.trim().toLowerCase());
  for (const required of ['legacy_customer_id', 'name', 'phone', 'governorate', 'city']) {
    if (!cols.includes(required)) throw new Error(`Missing column "${required}"`);
  }
  const rows: Row[] = body.map((r) => Object.fromEntries(cols.map((c, i) => [c, (r[i] ?? '').trim()])));

  const errors: { line: number; message: string }[] = [];
  const warnings: { line: number; message: string }[] = [];
  const stats = { rows: rows.length, customersCreated: 0, customersUpdated: 0, devicesCreated: 0, devicesUpdated: 0, skipped: 0 };
  const products = new Map((await prisma.product.findMany({ select: { id: true, sku: true } })).map((p) => [p.sku, p.id]));
  const phoneOwner = new Map<string, string>();

  const batch = commit ? await prisma.legacyImportBatch.create({ data: { source: file } }) : null;

  for (const [i, r] of rows.entries()) {
    const line = i + 2;
    const phone = normalizePhone(r.phone ?? '');
    const altPhone = r.alt_phone ? normalizePhone(r.alt_phone) : null;
    const dates = {
      installedAt: parseDate(r.installed_at ?? ''),
      lastMaintenanceAt: parseDate(r.last_maintenance_at ?? ''),
      nextMaintenanceAt: parseDate(r.next_maintenance_at ?? ''),
    };
    const problems = [
      !r.legacy_customer_id && 'legacy_customer_id فارغ',
      !r.name && 'الاسم فارغ',
      !phone && `رقم موبايل غير صحيح "${r.phone}"`,
      r.alt_phone && !altPhone && `رقم بديل غير صحيح "${r.alt_phone}"`,
      ...Object.entries(dates).filter(([, v]) => v === 'invalid').map(([k]) => `تاريخ غير صحيح في ${k}`),
      r.product_sku && !products.has(r.product_sku) && `كود منتج غير موجود "${r.product_sku}"`,
    ].filter(Boolean) as string[];
    if (problems.length) {
      errors.push({ line, message: problems.join('، ') });
      stats.skipped++;
      continue;
    }
    // Same phone under two different legacy customers: import both, but flag for the office.
    const owner = phoneOwner.get(phone!);
    if (owner && owner !== r.legacy_customer_id) warnings.push({ line, message: `الرقم ${phone} مكرر للعميلين ${owner} و ${r.legacy_customer_id}` });
    phoneOwner.set(phone!, r.legacy_customer_id);
    if (!commit) continue;

    await prisma.$transaction(async (tx) => {
      const existing = await tx.customer.findUnique({ where: { legacyCustomerId: r.legacy_customer_id } });
      const customer = existing
        ? await tx.customer.update({ where: { id: existing.id }, data: { name: r.name, phone: phone!, altPhone } })
        : await tx.customer.create({ data: { legacyCustomerId: r.legacy_customer_id, name: r.name, phone: phone!, altPhone } });
      stats[existing ? 'customersUpdated' : 'customersCreated']++;

      const addrMatch = await tx.address.findFirst({
        where: { customerId: customer.id, archivedAt: null, city: r.city, street: r.street || null },
      });
      const address = addrMatch ?? await tx.address.create({
        data: {
          customerId: customer.id, governorate: r.governorate, city: r.city, area: r.area || null,
          street: r.street || null, details: r.address_details || null,
          isDefault: (await tx.address.count({ where: { customerId: customer.id, archivedAt: null } })) === 0,
        },
      });

      if (!r.legacy_device_id && !r.serial_number && !r.model) return;
      const device = await tx.customerDevice.findFirst({
        where: r.legacy_device_id ? { legacyDeviceId: r.legacy_device_id } : { serialNumber: r.serial_number },
      });
      const data = {
        customerId: customer.id,
        addressId: address.id,
        modelName: r.model || 'جهاز من النظام القديم',
        productId: r.product_sku ? products.get(r.product_sku) : undefined,
        serialNumber: r.serial_number || null,
        installedAt: dates.installedAt as Date | null,
        nextMaintenanceAt: dates.nextMaintenanceAt as Date | null,
      };
      const saved = device
        ? await tx.customerDevice.update({ where: { id: device.id }, data })
        : await tx.customerDevice.create({ data: { ...data, legacyDeviceId: r.legacy_device_id || null } });
      stats[device ? 'devicesUpdated' : 'devicesCreated']++;

      if (dates.lastMaintenanceAt && !(await tx.maintenanceRecord.count({ where: { deviceId: saved.id, isLegacy: true, performedAt: dates.lastMaintenanceAt as Date } }))) {
        await tx.maintenanceRecord.create({
          data: { deviceId: saved.id, performedAt: dates.lastMaintenanceAt as Date, isLegacy: true, notes: 'آخر صيانة من النظام القديم' },
        });
      }
    });
  }

  if (batch) {
    await prisma.legacyImportBatch.update({
      where: { id: batch.id },
      data: { finishedAt: new Date(), stats, errors: [...errors, ...warnings.map((w) => ({ ...w, warning: true }))] },
    });
  }

  console.log(`\n${commit ? 'IMPORT' : 'DRY RUN (nothing written — add --commit to import)'}: ${file}`);
  console.table(stats);
  if (errors.length) {
    console.log(`\nErrors (${errors.length}) — rows skipped:`);
    for (const e of errors.slice(0, 50)) console.log(`  line ${e.line}: ${e.message}`);
  }
  if (warnings.length) {
    console.log(`\nWarnings (${warnings.length}):`);
    for (const w of warnings.slice(0, 50)) console.log(`  line ${w.line}: ${w.message}`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
