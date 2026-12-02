// Customer app: an office/imported customer signs up with their second number and sees their card —
// installments on the home screen and device, and reminders for maintenance and installments.
const BASE = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const s = Date.now().toString().slice(-7);
async function call(token, method, path, body, expect = [200, 201, 204]) {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  const data = res.status === 204 ? null : await res.json();
  const ok = expect.includes(res.status);
  if (!ok) { console.log(`FAIL ${method} ${path} → ${res.status} ${JSON.stringify(data?.message ?? data)}`); process.exitCode = 1; }
  return data;
}
const check = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label} ${extra}`); if (!cond) process.exitCode = 1; };
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const A = (await call('', 'POST', '/auth/login', { username: 'admin', password: process.argv[2] })).accessToken;
const phone = `0106${s}`;
const alt = `0127${s}`;
const c = await call(A, 'POST', '/customers', { name: `عميل كارت ${s}`, phone, altPhone: alt, address: { governorate: 'قنا', city: 'دشنا' } });
const d = await call(A, 'POST', `/customers/${c.id}/devices`, { modelName: '7 مراحل', addressId: c.addresses[0].id, installedAt: day(-200), nextMaintenanceAt: day(7) });
// The 3rd installment is due in 7 days, so the first two (two and one months earlier) are overdue.
const in7 = new Date(Date.now() + 7 * 86400000);
const start = new Date(Date.UTC(in7.getFullYear(), in7.getMonth() - 2, in7.getDate())).toISOString().slice(0, 10);
await call(A, 'POST', '/installments', { deviceId: d.id, total: 1500, downPayment: 300, installmentCount: 4, startsAt: start });

// Sign up with the second number → linked to the office record.
const otp = await call('', 'POST', '/auth/customer/otp', { phone: alt, purpose: 'REGISTER' });
const reg = await call('', 'POST', '/auth/customer/register', { phone: alt, code: otp.devCode, name: 'اسم من التطبيق' });
const C = reg.accessToken;
const me = await call(C, 'GET', '/customer/me');
check('signing up with the second number links the office card', me.id === c.id && me.stats.devices === 1);
check('home shows installments due', Number(me.installments?.dueNow) === 600 && Number(me.installments?.remaining) === 1200, JSON.stringify(me.installments));
check('home shows the next installment', me.installments?.next?.deviceId === d.id && Number(me.installments.next.amount) === 300);
check('next maintenance carries its due stages (none on a plain device)', Array.isArray(me.nextMaintenance?.dueStages));

const list = await call(C, 'GET', '/customer/devices');
check('device list carries the installment summary', list[0]?.installments?.paid === 0 && list[0].installments.count === 4);
const detail = await call(C, 'GET', `/customer/devices/${d.id}`);
check('device detail has the installment schedule', detail.installmentPlan?.installments.length === 4 && Number(detail.installmentPlan.dueNow) === 600);
check('visit count for "show all"', typeof detail._count?.maintenance === 'number');

// Office collects → the app sees it
await call(A, 'POST', `/installments/${d.id}/collect`, { amount: 600 });
const me2 = await call(C, 'GET', '/customer/me');
check('after paying, nothing due now', Number(me2.installments.dueNow) === 0 && Number(me2.installments.remaining) === 600);

// Reminders: maintenance in 7 days + installment in 7 days → one of each.
await call(A, 'POST', '/maintenance/reminders/run');
const notes = (await call(C, 'GET', '/notifications?pageSize=20')).items;
check('maintenance reminder sent', notes.some((n) => n.title === 'موعد صيانة جهازك قرب' && n.body.includes('بعد 7 أيام')), notes.map((n) => n.title).join(' | '));
check('installment reminder sent', notes.some((n) => n.title === 'ميعاد القسط' && n.body.includes('القسط 3')));

// A booked visit silences the maintenance reminder.
await call(A, 'POST', '/service-requests', { customerId: c.id, addressId: c.addresses[0].id, deviceId: d.id, kind: 'CARTRIDGE_REPLACEMENT' });
const before = (await call(C, 'GET', '/notifications?pageSize=50')).items.filter((n) => n.title === 'موعد صيانة جهازك قرب').length;
await call(A, 'POST', '/maintenance/reminders/run');
const after = (await call(C, 'GET', '/notifications?pageSize=50')).items.filter((n) => n.title === 'موعد صيانة جهازك قرب').length;
check('no maintenance reminder once a visit is booked', before === after, `${before} → ${after}`);
