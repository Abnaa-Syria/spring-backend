// Customer app API: OTP sign-up with legacy linking, store, orders → delivery, service requests.
// Usage: node customer.mjs <adminPassword>
import { randomUUID } from 'node:crypto';

const BASE = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const s = Date.now().toString().slice(-6);
const phoneA = `0101${s.slice(0, 6).padStart(7, '0')}`.slice(0, 11);
const phoneC = `0122${s.slice(0, 6).padStart(7, '0')}`.slice(0, 11);
// Valid Egyptian national ID shape: 2 + YYMMDD + gov + serial + check
const nidA = `2900101${s.slice(0, 6).padStart(7, '1')}`.slice(0, 14);

async function call(token, method, path, body, expect = [200, 201, 204]) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json();
  const ok = expect.includes(res.status);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path} → ${res.status}${ok && res.status < 400 ? '' : ' ' + JSON.stringify(data?.message ?? data)}`);
  if (!ok) process.exitCode = 1;
  return data;
}
const check = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label} ${extra}`); if (!cond) process.exitCode = 1; };

const A = (await call('', 'POST', '/auth/login', { username: 'admin', password: process.argv[2] })).accessToken;

// Existing record (as if imported from the legacy system / booked by the office)
const legacy = await call(A, 'POST', '/customers', { name: `عميل قديم ${s}`, phone: phoneA, address: { governorate: 'القاهرة', city: 'مدينة نصر', street: '3 مكرم عبيد' } });
await call(A, 'POST', `/customers/${legacy.id}/devices`, { modelName: 'فلتر 7 مراحل', serialNumber: `LG-${s}`, addressId: legacy.addresses[0].id, installedAt: '2025-06-01', nextMaintenanceAt: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10) });

// Sign-up
await call('', 'POST', '/auth/customer/otp', { phone: phoneA, purpose: 'LOGIN' }, [404]);
const otp = await call('', 'POST', '/auth/customer/otp', { phone: phoneA, purpose: 'REGISTER' });
check('dev code returned while no SMS provider', /^\d{4}$/.test(otp.devCode ?? ''));
await call('', 'POST', '/auth/customer/otp', { phone: phoneA, purpose: 'REGISTER' }, [429]);
await call('', 'POST', '/auth/customer/register', { phone: phoneA, code: '0000' === otp.devCode ? '1111' : '0000', name: 'اسم جديد', nationalId: nidA }, [400]);
await call('', 'POST', '/auth/customer/register', { phone: phoneA, code: otp.devCode, name: 'اسم جديد', nationalId: '12345678901234' }, [400]);
const reg = await call('', 'POST', '/auth/customer/register', { phone: phoneA, code: otp.devCode, name: 'اسم جديد', nationalId: nidA });
check('linked to existing record with its device', reg.linkedExistingRecord === true && reg.devices === 1, JSON.stringify({ linked: reg.linkedExistingRecord, devices: reg.devices }));
const C = reg.accessToken;

// Same national ID from a different phone is not auto-linked
const otpC = await call('', 'POST', '/auth/customer/otp', { phone: phoneC, purpose: 'REGISTER' });
await call('', 'POST', '/auth/customer/register', { phone: phoneC, code: otpC.devCode, name: 'منتحل', nationalId: nidA }, [409]);

// National ID is optional: sign-up with none (and with an empty string) works
const regNoId = await call('', 'POST', '/auth/customer/register', { phone: phoneC, code: otpC.devCode, name: 'بدون رقم قومي', nationalId: '' });
check('sign-up without national ID', !!regNoId?.accessToken);
const meNoId = await call(regNoId.accessToken, 'GET', '/customer/me');
check('no national ID stored', meNoId.nationalIdLast4 == null);

const me = await call(C, 'GET', '/customer/me');
check('profile keeps legacy name, shows next maintenance', me.name === `عميل قديم ${s}` && !!me.nextMaintenance, me.name);
const adminView = await call(A, 'GET', `/customers/${legacy.id}`);
check('admin sees only last 4 of national ID', adminView.nationalIdLast4 === nidA.slice(-4) && !JSON.stringify(adminView).includes(nidA));

// Access boundaries
await call(C, 'GET', '/technicians', undefined, [403]);
await call(C, 'GET', '/technician/tasks', undefined, [403]);

// Store
const device = await call(A, 'POST', '/products', { sku: `DEV-${s}`, type: 'DEVICE', nameAr: 'فلتر منزلي 5 مراحل', price: 4500, warrantyMonths: 12 });
const whs = await call(A, 'GET', '/inventory/warehouses');
await call(A, 'POST', '/inventory/receipts', { warehouseId: whs.find((w) => w.type === 'MAIN').id, items: [{ productId: device.id, quantity: 3 }] });
const shop = await call('', 'GET', `/shop/products?search=${encodeURIComponent('فلتر منزلي 5')}`);
check('public catalog shows product in stock', shop.items.some((p) => p.id === device.id && p.inStock));
await call(C, 'PUT', `/customer/favorites/${device.id}`);
check('favorite saved', (await call(C, 'GET', '/customer/favorites')).some((p) => p.id === device.id));
const cart = await call(C, 'PUT', `/customer/cart/items/${device.id}`, { quantity: 1 });
check('cart total', Number(cart.total) === 4500, cart.total);

const addresses = await call(C, 'GET', '/customer/addresses');
const key = randomUUID();
await call(C, 'POST', '/customer/orders', { addressId: addresses[0].id, paymentMethod: 'CARD', idempotencyKey: randomUUID() }, [400]);
const order = await call(C, 'POST', '/customer/orders', { addressId: addresses[0].id, paymentMethod: 'CASH', idempotencyKey: key });
const replay = await call(C, 'POST', '/customer/orders', { addressId: addresses[0].id, paymentMethod: 'CASH', idempotencyKey: key });
check('order idempotent', order.id === replay.id, order.number);
check('cart emptied', (await call(C, 'GET', '/customer/cart')).items.length === 0);

// Office fulfils the order
await call(A, 'POST', `/orders/${order.id}/status`, { status: 'DELIVERED' }, [409]);
await call(A, 'POST', `/orders/${order.id}/status`, { status: 'PREPARING' });
await call(A, 'POST', `/orders/${order.id}/status`, { status: 'OUT_FOR_DELIVERY' });
await call(A, 'POST', `/orders/${order.id}/status`, { status: 'DELIVERED' });
const delivered = await call(C, 'GET', `/customer/orders/${order.id}`);
check('order delivered with invoice', delivered.status === 'DELIVERED' && !!delivered.invoice, delivered.invoice?.number);
const devices = await call(C, 'GET', '/customer/devices');
check('purchased device added to "my devices"', devices.length === 2);
const reqs = await call(C, 'GET', '/customer/service-requests?scope=current');
check('installation request opened automatically', reqs.items.some((r) => r.kind === 'INSTALLATION'));

// Service request from the app
const legacyDevice = devices.find((d) => d.serialNumber === `LG-${s}`);
const sr = await call(C, 'POST', '/customer/service-requests', {
  kind: 'PERIODIC_MAINTENANCE', addressId: addresses[0].id, deviceId: legacyDevice.id,
  preferredDate: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), preferredSlot: '09:00-12:00', description: 'المياه ضعيفة',
});
await call(C, 'POST', `/customer/service-requests/${sr.id}/rate`, { rating: 5 }, [409]);
const srDetail = await call(C, 'GET', `/customer/service-requests/${sr.id}`);
check('customer can cancel a pending request', srDetail.canCancel === true);
await call(C, 'POST', `/customer/service-requests/${sr.id}/cancel`, { reason: 'سافرت' });
await call(C, 'POST', `/customer/service-requests/${sr.id}/cancel`, {}, [409]);

const notes = await call(C, 'GET', '/notifications');
console.log('   customer notifications:', notes.items.map((n) => n.title).join(' | '));
check('order notifications delivered', notes.items.filter((n) => n.body === order.number).length === 3);
const inv = await call(C, 'GET', '/customer/invoices');
check('invoice visible to customer', inv.items.some((i) => i.order?.number === order.number));

// Booking photos: visible to the assigned technician, not to other technicians.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const upload = async (token) => {
  const f = new FormData();
  f.append('file', new Blob([PNG]), 'fault.png');
  f.append('purpose', 'attachment');
  const res = await fetch(BASE + '/files', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: f });
  return res.json();
};
const custPhoto = await upload(C);
const srPhoto = await call(C, 'POST', '/customer/service-requests', {
  kind: 'FAULT_REPORT', addressId: addresses[0].id, deviceId: legacyDevice.id, description: 'تسريب', attachmentIds: [custPhoto.id],
  preferredDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10), preferredSlot: '12:00-15:00',
});
const mkTech = async (tag) => {
  const phone = '015' + String(Math.random()).slice(2, 10);
  await call(A, 'POST', '/technicians', { name: `فني صور ${tag}${s}`, username: `ph${tag}${s}`, password: 'Passw0rd!', phone, code: `PH${tag}-${s}`, specializations: ['MAINTENANCE'] });
  return (await call('', 'POST', '/auth/login', { username: phone, password: 'Passw0rd!' })).accessToken;
};
const TA = await mkTech('A');
const TB = await mkTech('B');
const techA = (await call(A, 'GET', `/technicians?search=PHA-${s}`)).items[0];
await call(A, 'POST', `/service-requests/${srPhoto.id}/assign`, { technicianId: techA.id });
const task = await call(TA, 'GET', `/technician/tasks/${srPhoto.id}`);
check('technician sees the customer photo marked as from the customer',
  task.attachments.length === 1 && task.attachments[0].file.uploadedBy?.type === 'CUSTOMER');
const techLink = await call(TA, 'GET', `/files/${custPhoto.id}/url`);
check('assigned technician can open the customer photo', !!techLink.url);
await call(TB, 'GET', `/files/${custPhoto.id}/url`, undefined, [403]);
