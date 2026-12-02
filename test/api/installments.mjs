// Installments: plans for new sales, the overdue/upcoming/settled lists, office and technician collection, rescheduling.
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
const month = (n) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + n); return d.toISOString().slice(0, 10); };

const A = (await call('', 'POST', '/auth/login', { username: 'admin', password: process.argv[2] })).accessToken;
async function customerWithDevice(tag) {
  const phone = `0108${s}${tag}`.slice(0, 11);
  const c = await call(A, 'POST', '/customers', { name: `عميل أقساط ${tag} ${s}`, phone, address: { governorate: 'قنا', city: 'دشنا', area: `نجع ${s}` } });
  const d = await call(A, 'POST', `/customers/${c.id}/devices`, { modelName: '7 مراحل', addressId: c.addresses[0].id, installedAt: month(-4) });
  return { c, d, phone };
}
const find = async (segment, phone) => (await call(A, 'GET', `/installments?segment=${segment}&search=${phone}`)).items;

// New plan: 3600 total, 600 down, 7 installments → 6×428 + 1×432, started 3 months ago so 3 are overdue.
const a = await customerWithDevice('1');
await call(A, 'POST', '/installments', { deviceId: a.d.id, total: 3600, downPayment: 3600, installmentCount: 7, startsAt: month(-2) }, [400]);
const plan = await call(A, 'POST', '/installments', { deviceId: a.d.id, total: 3600, downPayment: 600, installmentCount: 7, startsAt: month(-2) });
check('plan split into equal monthly installments', plan.installments.length === 7 && Number(plan.installments[0].amount) === 428 && Number(plan.installments[6].amount) === 432);
check('installments are a month apart', plan.installments[1].dueAt.slice(0, 7) === month(-1).slice(0, 7));
await call(A, 'POST', '/installments', { deviceId: a.d.id, total: 1000, downPayment: 0, installmentCount: 2, startsAt: month(1) }, [400]);
const card = (await call(A, 'GET', `/customers/${a.c.id}`)).devices[0];
check('device marked as installments with its terms', card.paymentType === 'INSTALLMENTS' && card.paymentTerms === '600+7×428');

let row = (await find('due', a.phone))[0];
check('overdue customer on the due list', row?.device.id === a.d.id && row.overdueCount === 3 && Number(row.dueNow) === 1284, JSON.stringify({ n: row?.overdueCount, due: row?.dueNow }));
check('row carries customer and area', row?.device.customer.phone === a.phone && row.device.address.area === `نجع ${s}`);

// Office collection pays the oldest first and does not touch any technician custody.
await call(A, 'POST', `/installments/${a.d.id}/collect`, { amount: 99999 }, [400]);
const paid = await call(A, 'POST', `/installments/${a.d.id}/collect`, { amount: 500, note: 'دفع في المكتب' });
check('office payment covers the oldest installment first', paid.seqs.join() === '1,2' && Number(paid.remaining) === 2500);
let detail = await call(A, 'GET', `/installments/${a.d.id}`);
check('first paid, second partly paid', Number(detail.installments[0].paidAmount) === 428 && Number(detail.installments[1].paidAmount) === 72 && !detail.installments[1].paidAt);
check('collection in the plan history', detail.device.activities[0]?.text.includes('في المكتب') && Number(detail.device.activities[0].amount) === 500);

// Technician collection goes into their cash custody.
const phone = '015' + String(Math.random()).slice(2, 10);
await call(A, 'POST', '/technicians', { name: `فني أقساط ${s}`, username: `inst${s}`, password: 'Passw0rd!', phone, code: `INS-${s}`, specializations: ['MAINTENANCE'] });
const tech = (await call(A, 'GET', `/technicians?search=INS-${s}`)).items[0];
await call(A, 'POST', `/installments/${a.d.id}/collect`, { amount: 784, technicianId: tech.id });
const cash = (await call(A, 'GET', '/custody/cash')).find((t) => t.technicianId === tech.id);
check('technician collection is in their cash custody', Number(cash?.cashInHand) === 784, cash?.cashInHand);
check('nothing overdue → moves to upcoming', !(await find('due', a.phone)).length && (await find('upcoming', a.phone)).length === 1);

// Rescheduling an installment
detail = await call(A, 'GET', `/installments/${a.d.id}`);
const next = detail.installments.find((i) => Number(i.paidAmount) < Number(i.amount));
await call(A, 'PATCH', `/installments/items/${detail.installments[0].id}`, { dueAt: month(2) }, [400]);
await call(A, 'PATCH', `/installments/items/${next.id}`, { dueAt: month(3), note: 'العميل طلب مهلة' });
const log = await call(A, 'GET', `/customers/${a.c.id}/activities`);
check('reschedule written to the history', log.items[0]?.text.startsWith(`تأجيل القسط ${next.seq}`) && log.items[0].text.includes('مهلة'));

// Paying everything → settled
const left = await call(A, 'GET', `/installments/${a.d.id}`);
await call(A, 'POST', `/installments/${a.d.id}/collect`, { amount: Number(left.remaining) });
check('fully paid → settled', (await find('settled', a.phone)).length === 1 && !(await find('upcoming', a.phone)).length);
const totals = await call(A, 'GET', '/installments/totals');
check('totals include this month’s collections', Number(totals.collectedThisMonth) >= 3600 - 600);
