// End-to-end smoke test for the office dispatch flow. Usage: node smoke.mjs <adminPassword>
const BASE = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const s = Date.now().toString().slice(-6);
let token = '';

async function call(method, path, body, expect = [200, 201, 204]) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json();
  const ok = expect.includes(res.status);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path} → ${res.status}${ok ? '' : ' ' + JSON.stringify(data)}`);
  if (!ok) process.exitCode = 1;
  return data;
}

for (let i = 0; i < 20; i++) {
  try { await fetch(BASE + '/health'); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
}

token = (await call('POST', '/auth/login', { username: 'admin', password: process.argv[2] })).accessToken;

const maint = await call('POST', '/technicians', {
  phone: '015' + String(Math.random()).slice(2, 10), name: `فني صيانة ${s}`, username: `maint${s}`, password: 'Passw0rd!', code: `TM-${s}`,
  serviceArea: 'مدينة نصر', specializations: ['MAINTENANCE'],
});
const inst = await call('POST', '/technicians', {
  phone: '015' + String(Math.random()).slice(2, 10), name: `فني تركيب ${s}`, username: `inst${s}`, password: 'Passw0rd!', code: `TI-${s}`,
  specializations: ['INSTALLATION'],
});
await call('POST', '/technicians', {
 phone: '015' + String(Math.random()).slice(2, 10), name: 'x', username: 'bad user', password: '1', code: 'x', specializations: [] }, [400]);

const product = await call('POST', '/products', {
  sku: `SPR-${s}`, type: 'DEVICE', nameAr: 'فلتر مياه منزلي 5 مراحل', price: 4500, warrantyMonths: 12,
});
const customer = await call('POST', '/customers', {
  name: `رنا عيسوي ${s}`, phone: '01012345678',
  address: { governorate: 'القاهرة', city: 'مدينة نصر', street: '3 مكرم عبيد' },
});
const addressId = customer.addresses[0].id;
const device = await call('POST', `/customers/${customer.id}/devices`, {
  productId: product.id, serialNumber: `SN-${s}`, addressId, installedAt: '2026-05-01',
});

const sr = await call('POST', '/service-requests', {
  customerId: customer.id, addressId, deviceId: device.id, kind: 'PERIODIC_MAINTENANCE',
  preferredDate: '2026-11-10', preferredSlot: '09:00-12:00', description: 'المياه ضعيفة',
});
console.log('   number:', sr.number, 'status:', sr.status);

const eligible = await call('GET', `/service-requests/${sr.id}/eligible-technicians`);
const ids = eligible.technicians.map((t) => t.id);
console.log(`   needs ${eligible.specialization}; maint listed=${ids.includes(maint.id)} inst listed=${ids.includes(inst.id)}`);
if (!ids.includes(maint.id) || ids.includes(inst.id)) { console.log('FAIL eligibility filter'); process.exitCode = 1; }

await call('POST', `/service-requests/${sr.id}/assign`, { technicianId: maint.id, scheduledAt: '2026-11-10T09:00:00.000Z' }, [200]);
await call('POST', `/service-requests/${sr.id}/assign`, { technicianId: inst.id }, [400]); // reassign without reason
await call('POST', `/service-requests/${sr.id}/assign`, { technicianId: inst.id, reason: 'الفني اعتذر' }, [200]);

// Address change keeps history and moves the open visit to the new address.
const newAddr = await call('PUT', `/customers/${customer.id}/addresses/${addressId}`, {
  governorate: 'القاهرة', city: 'التجمع الخامس', street: 'شارع 90',
});

const detail = await call('GET', `/service-requests/${sr.id}`);
console.log('   status:', detail.status, '| history:', detail.statusHistory.map((h) => h.toStatus).join(' → '),
  '| assignments:', detail.assignments.length, '| open:', detail.assignments.filter((a) => !a.unassignedAt).length,
  '| address moved:', detail.addressId === newAddr.id);

await call('POST', `/service-requests/${sr.id}/cancel`, { reason: 'العميل ألغى' }, [200]);
await call('POST', `/service-requests/${sr.id}/assign`, { technicianId: maint.id }, [409]);

const sr2 = await call('POST', '/service-requests', {
  customerId: customer.id, addressId: newAddr.id, kind: 'FAULT_REPORT', priority: 'EMERGENCY',
});
const e2 = await call('GET', `/service-requests/${sr2.id}/eligible-technicians`);
console.log('   emergency needs:', e2.specialization);

await call('GET', '/service-requests?unassigned=true');
await call('GET', `/customers/${customer.id}`);
console.log('   summary:', JSON.stringify(await call('GET', '/dashboard/summary')));

// A technician account must not reach admin endpoints.
token = (await call('POST', '/auth/login', { username: `maint${s}`, password: 'Passw0rd!' })).accessToken;
await call('GET', '/customers', undefined, [403]);
