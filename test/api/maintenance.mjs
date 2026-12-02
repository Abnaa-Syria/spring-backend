// Visit completion → cartridge + next maintenance dates; reports; due list; reminders.
import { randomUUID } from 'node:crypto';
const BASE = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const s = Date.now().toString().slice(-6);
async function call(token, method, path, body, expect = [200, 201, 204]) {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  const data = res.status === 204 ? null : await res.json();
  const ok = expect.includes(res.status);
  if (!ok) { console.log(`FAIL ${method} ${path} → ${res.status} ${JSON.stringify(data?.message ?? data)}`); process.exitCode = 1; }
  return data;
}
const check = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label} ${extra}`); if (!cond) process.exitCode = 1; };
const days = (d) => Math.round((new Date(d) - Date.now()) / 86400000);

const A = (await call('', 'POST', '/auth/login', { username: 'admin', password: process.argv[2] })).accessToken;
const phone = '015' + s.padStart(8, '7');
const tech = await call(A, 'POST', '/technicians', { name: `فني صيانة ${s}`, username: `mt${s}`, password: 'Passw0rd!', phone, code: `MT-${s}`, specializations: ['MAINTENANCE'] });
const cart = await call(A, 'POST', '/products', { sku: `MC-${s}`, type: 'CARTRIDGE', nameAr: 'شمعة كربون', price: 150, replacementIntervalDays: 60 });
const whs = await call(A, 'GET', '/inventory/warehouses');
const main = whs.find((w) => w.type === 'MAIN');
await call(A, 'POST', '/inventory/receipts', { warehouseId: main.id, items: [{ productId: cart.id, quantity: 4 }] });
await call(A, 'POST', '/inventory/transfers', { fromWarehouseId: main.id, toWarehouseId: whs.find((w) => w.technicianId === tech.id).id, items: [{ productId: cart.id, quantity: 4 }] });
const cust = await call(A, 'POST', '/customers', { name: `عميل صيانة ${s}`, phone: '01012' + s, address: { governorate: 'القاهرة', city: 'المعادي' } });
const dev = await call(A, 'POST', `/customers/${cust.id}/devices`, { modelName: 'فلتر 5 مراحل', addressId: cust.addresses[0].id });
const T = (await call('', 'POST', '/auth/login', { username: phone, password: 'Passw0rd!' })).accessToken;
check('technician logs in with mobile number', !!T);

async function visit() {
  const sr = await call(A, 'POST', '/service-requests', { customerId: cust.id, addressId: cust.addresses[0].id, deviceId: dev.id, kind: 'CARTRIDGE_REPLACEMENT' });
  await call(A, 'POST', `/service-requests/${sr.id}/assign`, { technicianId: tech.id, scheduledAt: new Date().toISOString() });
  await call(T, 'POST', `/technician/tasks/${sr.id}/status`, { status: 'ARRIVED' });
  await call(T, 'POST', `/technician/tasks/${sr.id}/status`, { status: 'IN_PROGRESS' });
  await call(T, 'POST', `/technician/tasks/${sr.id}/invoice`, { idempotencyKey: randomUUID(), items: [{ productId: cart.id, quantity: 1 }], payment: { method: 'CASH' } });
  return call(T, 'POST', `/technician/tasks/${sr.id}/complete`, {});
}
const done1 = await visit();
check('next maintenance = cartridge due (60 days, earlier than 90-day default)', days(done1.nextMaintenanceAt) === 60, `${days(done1.nextMaintenanceAt)} days`);
let detail = await call(A, 'GET', `/customers/${cust.id}`);
let d = detail.devices.find((x) => x.id === dev.id);
check('cartridge recorded on device', d.cartridges.length === 1 && days(d.cartridges[0].nextDueAt) === 60);
check('installation date filled', !!d.installedAt);
await visit();
detail = await call(A, 'GET', `/customers/${cust.id}`);
d = detail.devices.find((x) => x.id === dev.id);
check('second change replaces the cartridge (still one active)', d.cartridges.length === 1, `active=${d.cartridges.length}`);

const due = await call(A, 'GET', `/maintenance/due?days=70&pageSize=100&search=${encodeURIComponent(cust.phone)}`);
check('device appears in due list', due.items.some((x) => x.id === dev.id));
const rep = await call(A, 'GET', '/reports/summary');
const t = rep.technicians.find((x) => x.technicianId === tech.id);
check('report: technician completed 2 visits, revenue 300', t?.completed === 2 && t?.revenue === 300, JSON.stringify(t));
// Top products is a top-10 by revenue: the test cartridge (300) is listed unless 10 bigger sellers exist (e.g. demo data).
const listed = rep.topProducts.some((p) => p.id === cart.id);
const crowdedOut = rep.topProducts.length === 10 && rep.topProducts.every((p) => p.revenue >= 300);
check('report: top products include the cartridge (or top 10 is full of bigger sellers)', listed || crowdedOut);
const rem = await call(A, 'POST', '/maintenance/reminders/run');
check('reminder job runs', typeof rem.sent === 'number', `sent=${rem.sent}`);
await call(T, 'GET', '/reports/summary', undefined, [403]);
