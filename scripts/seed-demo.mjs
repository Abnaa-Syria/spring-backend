// Demo data for trying every screen (dashboard, technician app, customer app).
//
// Everything goes through the real API, so stock ledgers, custody, invoice numbering, cash
// custody, notifications and maintenance schedules are produced by the same code as in real use.
// A final step spreads the activity over the last two weeks (timestamps only) so charts and
// reports have history.
//
// Usage (from backend/):  node scripts/seed-demo.mjs
//   API_URL   default http://127.0.0.1:$PORT/api/v1 (PORT from .env)
//   admin password is read from SEED_ADMIN_PASSWORD in .env (or ADMIN_PASSWORD env)
// Refuses to run twice (checks for the demo SKUs).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import prismaPkg from '@prisma/client';

const { PrismaClient } = prismaPkg;

// ---------- setup ----------
const env = Object.fromEntries(
  readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }),
);
for (const [k, v] of Object.entries(env)) process.env[k] ??= v;
const BASE = process.env.API_URL ?? `http://127.0.0.1:${env.PORT ?? 3000}/api/v1`;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? env.SEED_ADMIN_PASSWORD;
const DEMO_PASSWORD = 'Spring@2026';
const DAY = 86_400_000;

async function call(token, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data?.message ?? data)}`);
  return data;
}
const login = async (username, password = DEMO_PASSWORD) =>
  (await call('', 'POST', '/auth/login', { username, password })).accessToken;
const step = (msg) => console.log('•', msg);
/** Cairo wall-clock time today (+ dayOffset) as ISO. */
const cairo = (hour, minute = 0, dayOffset = 0) => {
  const d = new Date(Date.now() + dayOffset * DAY);
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d);
  return new Date(`${ymd}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+02:00`).toISOString();
};
const dateOnly = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

const A = await login('admin', ADMIN_PASSWORD);
const existing = await call(A, 'GET', '/products?search=SPR-RO7');
if (existing.total > 0) { console.log('Demo data already present (SPR-RO7 exists). Nothing done.'); process.exit(0); }

// ---------- catalog ----------
step('الفئات والمنتجات');
const cat = {};
for (const [key, nameAr, sortOrder] of [['dev', 'أجهزة الفلترة', 1], ['crt', 'شمعات الفلاتر', 2], ['sp', 'قطع الغيار', 3], ['acc', 'إكسسوارات', 4]]) {
  cat[key] = (await call(A, 'POST', '/categories', { nameAr, sortOrder })).id;
}
const P = {};
const product = async (key, dto) => { P[key] = await call(A, 'POST', '/products', dto); };
await product('ro7', { sku: 'SPR-RO7', type: 'DEVICE', categoryId: cat.dev, nameAr: 'فلتر Spring RO سبع مراحل', price: 6200, compareAtPrice: 6900, warrantyMonths: 24, descriptionAr: 'تنقية بالتناضح العكسي مع شمعة معادن، خزان 12 لتر وحنفية ستانلس.' });
await product('ro5', { sku: 'SPR-RO5', type: 'DEVICE', categoryId: cat.dev, nameAr: 'فلتر Spring RO خمس مراحل', price: 4500, warrantyMonths: 12, descriptionAr: 'الاختيار الأشهر للمنازل، تنقية كاملة بالتناضح العكسي.' });
await product('uf3', { sku: 'SPR-UF3', type: 'DEVICE', categoryId: cat.dev, nameAr: 'فلتر تحت الحوض ثلاث مراحل', price: 2800, warrantyMonths: 12, descriptionAr: 'بدون كهرباء ولا خزان، مناسب للمطابخ الصغيرة.' });
await product('cool', { sku: 'SPR-COOL', type: 'DEVICE', categoryId: cat.dev, nameAr: 'برج تحلية بمبرد', price: 9500, compareAtPrice: 10400, warrantyMonths: 24, descriptionAr: 'مياه باردة وساخنة مع تنقية سبع مراحل.' });
await product('pp', { sku: 'CRT-PP5', type: 'CARTRIDGE', categoryId: cat.crt, nameAr: 'شمعة قطن 5 ميكرون', price: 120, replacementIntervalDays: 90 });
await product('gac', { sku: 'CRT-GAC', type: 'CARTRIDGE', categoryId: cat.crt, nameAr: 'شمعة كربون حبيبي', price: 150, replacementIntervalDays: 120 });
await product('cto', { sku: 'CRT-CTO', type: 'CARTRIDGE', categoryId: cat.crt, nameAr: 'شمعة كربون بلوك', price: 170, replacementIntervalDays: 180 });
await product('mem', { sku: 'CRT-MEM75', type: 'CARTRIDGE', categoryId: cat.crt, nameAr: 'ممبرين RO 75 جالون', price: 950, replacementIntervalDays: 730 });
await product('min', { sku: 'CRT-MIN', type: 'CARTRIDGE', categoryId: cat.crt, nameAr: 'شمعة معادن', price: 220, replacementIntervalDays: 365 });
await product('t33', { sku: 'CRT-T33', type: 'CARTRIDGE', categoryId: cat.crt, nameAr: 'شمعة بوست كربون T33', price: 180, replacementIntervalDays: 365 });
await product('pump', { sku: 'SP-PUMP', type: 'SPARE_PART', categoryId: cat.sp, nameAr: 'طلمبة رفع ضغط', price: 1450, warrantyMonths: 6 });
await product('sol', { sku: 'SP-SOL', type: 'SPARE_PART', categoryId: cat.sp, nameAr: 'محبس كهربائي', price: 380 });
await product('tank', { sku: 'SP-TANK', type: 'SPARE_PART', categoryId: cat.sp, nameAr: 'خزان 12 لتر', price: 850 });
await product('adpt', { sku: 'SP-ADPT', type: 'SPARE_PART', categoryId: cat.sp, nameAr: 'محول كهرباء 24 فولت', price: 320 });
await product('fauc', { sku: 'AC-FAUC', type: 'ACCESSORY', categoryId: cat.acc, nameAr: 'حنفية ستانلس للفلتر', price: 450 });
await product('hose', { sku: 'AC-HOSE', type: 'ACCESSORY', categoryId: cat.acc, nameAr: 'طقم خراطيم ووصلات', price: 60 });

// ---------- main warehouse stock (a few deliberately low) ----------
step('استلام بضاعة للمخزن الرئيسي');
const whs = await call(A, 'GET', '/inventory/warehouses');
const MAIN = whs.find((w) => w.type === 'MAIN');
await call(A, 'POST', '/inventory/receipts', {
  warehouseId: MAIN.id, note: 'فاتورة مورد رقم 1045 — شركة النيل للفلاتر',
  items: [
    { productId: P.ro7.id, quantity: 14 }, { productId: P.ro5.id, quantity: 20 }, { productId: P.uf3.id, quantity: 4 },
    { productId: P.cool.id, quantity: 3 }, { productId: P.pp.id, quantity: 160 }, { productId: P.gac.id, quantity: 120 },
    { productId: P.cto.id, quantity: 90 }, { productId: P.mem.id, quantity: 25 }, { productId: P.min.id, quantity: 60 },
    { productId: P.t33.id, quantity: 60 }, { productId: P.pump.id, quantity: 12 }, { productId: P.sol.id, quantity: 18 },
    { productId: P.tank.id, quantity: 5 }, { productId: P.adpt.id, quantity: 15 }, { productId: P.fauc.id, quantity: 22 },
    { productId: P.hose.id, quantity: 80 },
  ],
});

// ---------- office staff ----------
step('موظفين الإدارة');
const roles = await call(A, 'GET', '/roles');
const roleId = (code) => roles.find((r) => r.code === code).id;
for (const [name, username, phone, code] of [
  ['منى عبد الحميد', 'mona.ops', '01001112233', 'OPERATIONS'],
  ['ياسمين فاروق', 'yasmin.cs', '01001112244', 'CUSTOMER_SERVICE'],
  ['خالد منصور', 'khaled.acc', '01001112255', 'ACCOUNTANT'],
  ['سامح جرجس', 'sameh.store', '01001112266', 'INVENTORY'],
  ['هشام البنا', 'hesham.sales', '01001112277', 'SALES_MANAGER'],
]) {
  await call(A, 'POST', '/users', { name, username, phone, password: DEMO_PASSWORD, roleIds: [roleId(code)] });
}

// ---------- technicians + custody ----------
step('الفنيين وعهدهم');
const TECHS = [
  ['محمود السيد', 'mahmoud', '01111110001', 'T-101', 'مدينة نصر ومصر الجديدة', ['MAINTENANCE', 'EMERGENCY']],
  ['أحمد فتحي', 'ahmed', '01111110002', 'T-102', 'المعادي وحلوان', ['MAINTENANCE']],
  ['كريم عادل', 'karim', '01111110003', 'T-103', 'التجمع والشروق', ['INSTALLATION', 'MAINTENANCE']],
  ['مصطفى حسن', 'mostafa', '01111110004', 'T-104', 'الجيزة والدقي', ['MAINTENANCE']],
  ['عمرو إبراهيم', 'amr', '01111110005', 'T-105', 'أكتوبر والشيخ زايد', ['INSTALLATION']],
  ['إسلام رجب', 'eslam', '01111110006', 'T-106', 'شبرا والعباسية', ['MAINTENANCE', 'EMERGENCY']],
];
const T = {};
const whsAfter = async () => call(A, 'GET', '/inventory/warehouses');
for (const [name, username, phone, code, serviceArea, specializations] of TECHS) {
  T[username] = await call(A, 'POST', '/technicians', { name, username, phone, password: DEMO_PASSWORD, code, serviceArea, specializations });
}
const allWh = await whsAfter();
for (const t of Object.values(T)) {
  const wh = allWh.find((w) => w.technicianId === t.id);
  t.warehouseId = wh.id;
  const installer = t.specializations.includes('INSTALLATION');
  await call(A, 'POST', '/inventory/transfers', {
    fromWarehouseId: MAIN.id, toWarehouseId: wh.id, note: `صرف عهدة بداية الأسبوع — ${t.name}`,
    items: [
      { productId: P.pp.id, quantity: 12 }, { productId: P.gac.id, quantity: 10 }, { productId: P.cto.id, quantity: 8 },
      { productId: P.mem.id, quantity: 2 }, { productId: P.min.id, quantity: 4 }, { productId: P.t33.id, quantity: 4 },
      { productId: P.sol.id, quantity: 2 }, { productId: P.adpt.id, quantity: 1 }, { productId: P.hose.id, quantity: 6 },
      ...(installer ? [{ productId: P.ro5.id, quantity: 2 }, { productId: P.ro7.id, quantity: 1 }, { productId: P.fauc.id, quantity: 2 }] : [{ productId: P.pump.id, quantity: 1 }]),
    ],
  });
  t.token = await login(t.username);
}

// ---------- customers, addresses, devices ----------
step('العملاء وأجهزتهم');
const CUSTOMERS = [
  ['أحمد عبد الرحمن', '01012345001', 'القاهرة', 'مدينة نصر', 'الحي السابع', '15 شارع عباس العقاد', 'ro7', -400, 'L-10021'],
  ['سارة محمود', '01012345002', 'القاهرة', 'مصر الجديدة', 'الكوربة', '8 شارع بغداد', 'ro5', -300, null],
  ['محمد علي حسن', '01012345003', 'القاهرة', 'المعادي', 'دجلة', '23 شارع 9', 'ro5', -200, 'L-10087'],
  ['هبة مصطفى', '01012345004', 'القاهرة', 'التجمع الخامس', 'النرجس', 'فيلا 112 النرجس 2', 'cool', -150, null],
  ['عمر خالد', '01012345005', 'الجيزة', 'الدقي', 'المساحة', '4 شارع المساحة', 'uf3', -95, null],
  ['نادية فؤاد', '01012345006', 'الجيزة', 'الشيخ زايد', 'الحي الثامن', 'عمارة 31', 'ro7', -60, 'L-10102'],
  ['يوسف إبراهيم', '01012345007', 'القاهرة', 'شبرا', 'روض الفرج', '41 شارع شبرا', 'ro5', -500, null],
  ['دينا سمير', '01012345008', 'القاهرة', 'مدينة نصر', 'المنطقة الثامنة', '7 شارع مكرم عبيد', 'ro5', -85, null],
  ['طارق حلمي', '01012345009', 'القاهرة', 'حلوان', 'حدائق حلوان', '19 شارع منصور', null, -700, 'L-09931'],
  ['مريم أشرف', '01012345010', 'القاهرة', 'المعادي', 'زهراء المعادي', 'عمارة 14 ب', 'ro7', -30, null],
  ['حسام الدين فاروق', '01012345011', 'الجيزة', 'أكتوبر', 'الحي المتميز', 'فيلا 7', 'cool', -120, null],
  ['إيمان رشاد', '01012345012', 'القاهرة', 'العباسية', 'الوايلي', '3 شارع الجيش', 'uf3', -88, null],
  ['شريف نبيل', '01012345013', 'القاهرة', 'الشروق', 'الحي الأول', 'عمارة 52', 'ro5', -250, null],
  ['رانيا عصام', '01012345014', 'الجيزة', 'المهندسين', 'جامعة الدول', '66 شارع جامعة الدول العربية', 'ro7', -10, null],
  ['وليد سعيد', '01012345015', 'القاهرة', 'مصر الجديدة', 'ميدان الحجاز', '12 شارع الحجاز', null, -900, 'L-09870'],
  ['لمياء حسين', '01012345016', 'القاهرة', 'مدينة نصر', 'عباس العقاد', '90 عباس العقاد', 'ro5', -45, null],
  ['أيمن صلاح', '01012345017', 'الجيزة', 'فيصل', 'الطالبية', '5 شارع العشرين', 'uf3', -180, null],
  ['نهى كمال', '01012345018', 'القاهرة', 'التجمع الخامس', 'البنفسج', 'فيلا 23', 'ro7', -365, null],
];
const C = [];
for (const [name, phone, governorate, city, area, street, prod, installedDays, legacyCustomerId] of CUSTOMERS) {
  const c = await call(A, 'POST', '/customers', { name, phone, address: { governorate, city, area, street, building: String(1 + (phone.slice(-2) % 40)) } });
  c.legacyCustomerId = legacyCustomerId; // set in the final step (only the importer writes it)
  const addressId = c.addresses[0].id;
  const dev = await call(A, 'POST', `/customers/${c.id}/devices`, {
    ...(prod ? { productId: P[prod].id } : { modelName: 'فلتر 7 مراحل (موديل قديم)' }),
    serialNumber: `SN-${phone.slice(-5)}`, addressId, installedAt: dateOnly(installedDays),
    nextMaintenanceAt: dateOnly(installedDays + 90 * Math.ceil(-installedDays / 90)),
  });
  C.push({ ...c, addressId, deviceId: dev.id });
}
// A second address for one customer (office + home)
await call(A, 'POST', `/customers/${C[1].id}/addresses`, { label: 'العمل', governorate: 'القاهرة', city: 'وسط البلد', area: 'جاردن سيتي', street: '5 شارع القصر العيني' });

// ---------- visits ----------
step('طلبات الخدمة والزيارات');
const doneVisits = []; // { srId, daysAgo, rating }
const createSr = (c, kind, extra = {}) =>
  call(A, 'POST', '/service-requests', { customerId: c.id, addressId: c.addressId, deviceId: c.deviceId, kind, ...extra });
const assign = (sr, tech, scheduledAt) => call(A, 'POST', `/service-requests/${sr.id}/assign`, { technicianId: tech.id, scheduledAt });
const move = async (tech, sr, ...statuses) => { for (const status of statuses) await call(tech.token, 'POST', `/technician/tasks/${sr.id}/status`, { status }); };
const invoice = (tech, sr, items, payment) =>
  call(tech.token, 'POST', `/technician/tasks/${sr.id}/invoice`, { idempotencyKey: randomUUID(), items, payment });

// Completed visits spread over the last 14 days (dates adjusted at the end).
const COMPLETED = [
  [0, 'mahmoud', 'CARTRIDGE_REPLACEMENT', [['pp', 1], ['gac', 1], ['cto', 1]], 'CASH', 13, 5, 'الفني محترم جداً وشرح كل حاجة'],
  [1, 'ahmed', 'PERIODIC_MAINTENANCE', [['pp', 1]], 'CASH', 12, 4, null],
  [2, 'ahmed', 'CARTRIDGE_REPLACEMENT', [['pp', 1], ['gac', 1]], 'BANK_TRANSFER', 11, 5, 'سريع ومنظم'],
  [3, 'karim', 'PERIODIC_MAINTENANCE', [['min', 1], ['t33', 1]], 'CASH', 10, 5, null],
  [4, 'mostafa', 'FAULT_REPORT', [['sol', 1], ['hose', 1]], 'CASH', 9, 3, 'اتأخر ساعة عن الميعاد'],
  [5, 'mostafa', 'CARTRIDGE_REPLACEMENT', [['pp', 1], ['gac', 1], ['cto', 1], ['mem', 1]], 'BANK_TRANSFER', 8, 5, null],
  [6, 'eslam', 'PERIODIC_MAINTENANCE', [['pp', 1]], 'CASH', 7, 4, null],
  [7, 'mahmoud', 'CARTRIDGE_REPLACEMENT', [['pp', 1], ['gac', 1]], 'CASH', 6, 5, 'ممتاز'],
  [8, 'ahmed', 'FAULT_REPORT', [['adpt', 1]], 'CASH', 5, 4, null],
  [9, 'ahmed', 'CARTRIDGE_REPLACEMENT', [['pp', 1], ['gac', 1], ['cto', 1]], 'CASH', 4, 5, null],
  [10, 'karim', 'PERIODIC_MAINTENANCE', [['min', 1]], 'BANK_TRANSFER', 3, null, null],
  [11, 'eslam', 'CARTRIDGE_REPLACEMENT', [['pp', 1], ['cto', 1]], 'CASH', 2, 2, 'الشمعة الجديدة فيها تسريب بسيط'],
  [12, 'karim', 'CARTRIDGE_REPLACEMENT', [['pp', 1], ['gac', 1], ['cto', 1]], 'CASH', 1, 5, null],
  [13, 'mostafa', 'PERIODIC_MAINTENANCE', [['pp', 1]], 'CASH', 1, null, null],
  [15, 'mahmoud', 'CARTRIDGE_REPLACEMENT', [['gac', 1]], 'CASH', 0, null, null],
  [16, 'mahmoud', 'PERIODIC_MAINTENANCE', [['pp', 1], ['hose', 1]], 'BANK_TRANSFER', 0, null, null],
];
const transferInvoices = [];
for (const [ci, tk, kind, items, method, daysAgo, rating, comment] of COMPLETED) {
  const tech = T[tk];
  const sr = await createSr(C[ci], kind, { description: kind === 'FAULT_REPORT' ? 'الفلتر بيصفّر والمياه ضعيفة' : undefined });
  await assign(sr, tech, cairo(10 + (ci % 6), 0));
  await move(tech, sr, 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS');
  const inv = await invoice(tech, sr, items.map(([k, quantity]) => ({ productId: P[k].id, quantity })),
    method === 'CASH' ? { method: 'CASH' } : { method: 'BANK_TRANSFER', reference: `IPN-${String(800000 + ci * 137).slice(-6)}` });
  if (method !== 'CASH') transferInvoices.push(inv);
  await call(tech.token, 'POST', `/technician/tasks/${sr.id}/complete`, { notes: 'تم تنفيذ الزيارة واختبار جودة المياه' });
  doneVisits.push({ srId: sr.id, daysAgo, rating, comment });
}
// Office confirms the older transfers; the newest two stay pending for the demo.
const pendingPayments = await call(A, 'GET', '/payments?status=PENDING_VERIFICATION&pageSize=100');
for (const inv of transferInvoices.slice(0, -2)) {
  const p = pendingPayments.items.find((x) => x.invoice.id === inv.id);
  if (p) await call(A, 'POST', `/payments/${p.id}/verify`, { approve: true });
}

// Today's board: on the way / in progress / assigned / unassigned / emergency.
const today = [
  [14, 'karim', 'PERIODIC_MAINTENANCE', 'IN_PROGRESS', 11],
  [16, 'ahmed', 'CARTRIDGE_REPLACEMENT', 'ON_THE_WAY', 12],
  [17, 'mostafa', 'PERIODIC_MAINTENANCE', 'ARRIVED', 13],
  [0, 'eslam', 'FAULT_REPORT', null, 15],
  [3, 'mahmoud', 'CARTRIDGE_REPLACEMENT', null, 16],
  [7, 'ahmed', 'PERIODIC_MAINTENANCE', null, 17],
];
for (const [ci, tk, kind, status, hour] of today) {
  const sr = await createSr(C[ci], kind, kind === 'FAULT_REPORT' ? { priority: 'URGENT', description: 'تسريب مياه من تحت الحوض' } : {});
  await assign(sr, T[tk], cairo(hour, 30));
  if (status === 'ON_THE_WAY') await move(T[tk], sr, 'ON_THE_WAY');
  if (status === 'ARRIVED') await move(T[tk], sr, 'ON_THE_WAY', 'ARRIVED');
  if (status === 'IN_PROGRESS') await move(T[tk], sr, 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS');
}
// Tomorrow's scheduled work
for (const [ci, tk, kind, hour] of [[5, 'karim', 'CARTRIDGE_REPLACEMENT', 10], [9, 'mahmoud', 'PERIODIC_MAINTENANCE', 12], [12, 'eslam', 'PERIODIC_MAINTENANCE', 14]]) {
  const sr = await createSr(C[ci], kind);
  await assign(sr, T[tk], cairo(hour, 0, 1));
}
// Waiting for dispatch (no technician yet)
await createSr(C[8], 'FAULT_REPORT', { priority: 'EMERGENCY', description: 'الفلتر بيسرّب مياه على الأرض' });
await createSr(C[10], 'FAULT_REPORT', { priority: 'EMERGENCY', description: 'المحبس مش بيقفل والطلمبة شغالة على طول' });
await createSr(C[11], 'PERIODIC_MAINTENANCE', { preferredDate: dateOnly(2), preferredSlot: '09:00-12:00' });
await createSr(C[13], 'CARTRIDGE_REPLACEMENT', { preferredDate: dateOnly(3), preferredSlot: '12:00-15:00', description: 'طعم المياه اتغير' });
await createSr(C[15], 'INSTALLATION', { deviceId: undefined, preferredDate: dateOnly(1), preferredSlot: '15:00-18:00', description: 'تركيب فلتر جديد اشتراه من المعرض' });
const cancelled = await createSr(C[6], 'PERIODIC_MAINTENANCE');
await call(A, 'POST', `/service-requests/${cancelled.id}/cancel`, { reason: 'العميل مسافر وطلب التأجيل' });

// ---------- cash custody ----------
step('توريد النقدية');
for (const [tk, amount, approve] of [['ahmed', 600, true], ['mahmoud', 400, true], ['karim', 300, null], ['eslam', 200, null]]) {
  const h = await call(T[tk].token, 'POST', '/technician/cash-handovers', { amount, note: 'توريد للخزنة' });
  if (approve) await call(A, 'POST', `/custody/handovers/${h.id}/review`, { approve: true });
}

// ---------- leads ----------
step('الترشيحات');
const assignees = await call(A, 'GET', '/leads/assignees');
const sales = assignees.find((u) => u.name === 'هشام البنا') ?? assignees[0];
const LEADS = [
  ['mahmoud', 'جار أحمد عبد الرحمن', '01223344001', 'مدينة نصر', 'ro7', 'WON', 'اشترى فلتر سبع مراحل'],
  ['ahmed', 'صاحب صيدلية في المعادي', '01223344002', 'المعادي', 'cool', 'CONTACTED', 'عايز عرض سعر لمبرد'],
  ['karim', 'مدرسة خاصة في التجمع', '01223344003', 'التجمع الخامس', 'cool', 'NEW', 'محتاجين 3 أبراج'],
  ['mostafa', 'أخت عمر خالد', '01223344004', 'الدقي', 'ro5', 'LOST', 'اشترت من مكان تاني'],
  ['eslam', 'قريب يوسف إبراهيم', '01223344005', 'شبرا', 'uf3', 'NEW', null],
  ['ahmed', 'مكتب محاماة', '01223344006', 'المعادي', 'ro7', 'NEW', 'يفضل التواصل بعد الساعة 5'],
];
for (const [tk, customerName, phone, area, prod, status, note] of LEADS) {
  const lead = await call(T[tk].token, 'POST', '/technician/leads', { customerName, phone, area, productId: P[prod].id, notes: note ?? undefined, contactConsent: true });
  if (status !== 'NEW') await call(A, 'PATCH', `/leads/${lead.id}`, { status: 'CONTACTED', assigneeId: sales.id });
  if (status === 'WON' || status === 'LOST') await call(A, 'PATCH', `/leads/${lead.id}`, { status, outcomeNote: note });
}

// ---------- customer app accounts + store orders ----------
step('حسابات تطبيق العميل وطلبات المتجر');
async function appCustomer(phone, name, nationalId) {
  const otp = await call('', 'POST', '/auth/customer/otp', { phone, purpose: 'REGISTER' });
  if (!otp.devCode) throw new Error('SMS provider is not "console": cannot auto-register demo app customers');
  return (await call('', 'POST', '/auth/customer/register', { phone, code: otp.devCode, name, nationalId })).accessToken;
}
// Linked to an existing office record (same phone) + two brand-new app users.
const app1 = await appCustomer(C[1].phone, C[1].name, '29001011201234');
const app2 = await appCustomer('01099887701', 'أمل رأفت', '29105151201456');
const app3 = await appCustomer('01099887702', 'باسم توفيق', '28812241201789');

const order = async (token, items, addressBody) => {
  let addresses = await call(token, 'GET', '/customer/addresses');
  if (!addresses.length) {
    await call(token, 'POST', '/customer/addresses', addressBody);
    addresses = await call(token, 'GET', '/customer/addresses');
  }
  for (const [k, quantity] of items) await call(token, 'PUT', `/customer/cart/items/${P[k].id}`, { quantity });
  return call(token, 'POST', '/customer/orders', { addressId: addresses[0].id, paymentMethod: 'CASH', idempotencyKey: randomUUID(), notes: 'برجاء الاتصال قبل الوصول' });
};
const addr2 = { governorate: 'القاهرة', city: 'مدينة نصر', area: 'الحي العاشر', street: '18 شارع أحمد الزمر', building: '18', floor: '4', apartment: '12' };
const addr3 = { governorate: 'الجيزة', city: 'الهرم', area: 'المريوطية', street: '9 شارع الملك فيصل', building: '9', floor: '2', apartment: '5' };
const o1 = await order(app2, [['ro7', 1], ['fauc', 1]], addr2); // delivered → installation request + device
for (const status of ['PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) await call(A, 'POST', `/orders/${o1.id}/status`, { status });
const o2 = await order(app3, [['pp', 2], ['gac', 2], ['cto', 1]], addr3); // out for delivery
for (const status of ['PREPARING', 'OUT_FOR_DELIVERY']) await call(A, 'POST', `/orders/${o2.id}/status`, { status });
const o3 = await order(app1, [['min', 1], ['t33', 1]], null); // preparing
await call(A, 'POST', `/orders/${o3.id}/status`, { status: 'PREPARING' });
await order(app2, [['hose', 2]], addr2); // new
const o5 = await order(app3, [['uf3', 1]], addr3); // cancelled
await call(A, 'POST', `/orders/${o5.id}/status`, { status: 'CANCELLED', note: 'العميل غيّر رأيه' });
await call(app3, 'PUT', `/customer/favorites/${P.cool.id}`);
await call(app3, 'PUT', `/customer/favorites/${P.ro7.id}`);
// A booking straight from the app
const appAddr = await call(app1, 'GET', '/customer/addresses');
const appDevices = await call(app1, 'GET', '/customer/devices');
await call(app1, 'POST', '/customer/service-requests', {
  kind: 'CARTRIDGE_REPLACEMENT', addressId: appAddr[0].id, deviceId: appDevices[0]?.id,
  preferredDate: dateOnly(2), preferredSlot: '12:00-15:00', description: 'عايزة أغير الشمعات قبل السفر',
});

// ---------- history: spread activity over the last two weeks ----------
step('توزيع النشاط على آخر أسبوعين');
const prisma = new PrismaClient();
try {
  for (const v of doneVisits) {
    const d = v.daysAgo;
    if (d > 0) {
      await prisma.$executeRaw`UPDATE service_requests SET createdAt = DATE_SUB(createdAt, INTERVAL ${d + 1} DAY), scheduledAt = DATE_SUB(scheduledAt, INTERVAL ${d} DAY), completedAt = DATE_SUB(completedAt, INTERVAL ${d} DAY) WHERE id = ${v.srId}`;
      await prisma.$executeRaw`UPDATE service_status_history SET createdAt = DATE_SUB(createdAt, INTERVAL ${d} DAY) WHERE requestId = ${v.srId}`;
      await prisma.$executeRaw`UPDATE invoices SET issuedAt = DATE_SUB(issuedAt, INTERVAL ${d} DAY) WHERE serviceRequestId = ${v.srId}`;
      await prisma.$executeRaw`UPDATE payments p JOIN invoices i ON i.id = p.invoiceId SET p.createdAt = DATE_SUB(p.createdAt, INTERVAL ${d} DAY), p.verifiedAt = IF(p.verifiedAt IS NULL, NULL, DATE_SUB(p.verifiedAt, INTERVAL ${d} DAY)) WHERE i.serviceRequestId = ${v.srId}`;
      await prisma.$executeRaw`UPDATE maintenance_records SET performedAt = DATE_SUB(performedAt, INTERVAL ${d} DAY) WHERE serviceRequestId = ${v.srId}`;
      await prisma.$executeRaw`UPDATE device_cartridges dc JOIN maintenance_records m ON m.id = dc.maintenanceRecordId SET dc.installedAt = DATE_SUB(dc.installedAt, INTERVAL ${d} DAY), dc.nextDueAt = IF(dc.nextDueAt IS NULL, NULL, DATE_SUB(dc.nextDueAt, INTERVAL ${d} DAY)) WHERE m.serviceRequestId = ${v.srId}`;
      await prisma.$executeRaw`UPDATE customer_devices cd JOIN service_requests sr ON sr.deviceId = cd.id SET cd.nextMaintenanceAt = DATE_SUB(cd.nextMaintenanceAt, INTERVAL ${d} DAY) WHERE sr.id = ${v.srId}`;
    }
    if (v.rating) {
      await prisma.$executeRaw`UPDATE service_requests SET rating = ${v.rating}, ratingComment = ${v.comment}, ratedAt = DATE_ADD(completedAt, INTERVAL 3 HOUR) WHERE id = ${v.srId}`;
    }
  }
  // Delivered order: placed four days ago, delivered two days ago.
  await prisma.$executeRaw`UPDATE orders SET createdAt = DATE_SUB(createdAt, INTERVAL 4 DAY) WHERE id = ${o1.id}`;
  await prisma.$executeRaw`UPDATE invoices SET issuedAt = DATE_SUB(issuedAt, INTERVAL 2 DAY) WHERE orderId = ${o1.id}`;
  // Customers joined over the last months (oldest first).
  for (let i = 0; i < C.length; i++) {
    const daysAgo = Math.round(150 - (i * 150) / C.length);
    await prisma.$executeRaw`UPDATE customers SET createdAt = DATE_SUB(createdAt, INTERVAL ${daysAgo} DAY), legacyCustomerId = ${C[i].legacyCustomerId} WHERE id = ${C[i].id}`;
  }
} finally {
  await prisma.$disconnect();
}

console.log(`
تم. بيانات الدخول التجريبية (كلمة المرور لكل الحسابات: ${DEMO_PASSWORD})
  لوحة التحكم: mona.ops (تشغيل) · yasmin.cs (خدمة عملاء) · khaled.acc (محاسب) · sameh.store (مخزن) · hesham.sales (مبيعات)
  تطبيق الفني:  ${TECHS.map((t) => `${t[1]} / ${t[2]}`).join(' · ')}
  تطبيق العميل (الدخول برقم الموبايل وكود التحقق يظهر على الشاشة): ${C[1].phone} · 01099887701 · 01099887702
`);
