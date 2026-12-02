// Closing a visit like the Excel card: stages changed, salt readings (TDS), membrane alert, activity log.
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
const phone = '015' + s.padStart(8, '6');
const tech = await call(A, 'POST', '/technicians', { name: `فني كارت ${s}`, username: `vc${s}`, password: 'Passw0rd!', phone, code: `VC-${s}`, specializations: ['MAINTENANCE'] });
const T = (await call('', 'POST', '/auth/login', { username: phone, password: 'Passw0rd!' })).accessToken;

// Stage cartridges (the catalog may already have them from the Excel import; any product of the stage is used).
for (const [stage, days_] of [[1, 91], [2, 183], [3, 183], [4, null]]) {
  const p = await call(A, 'POST', '/products', { sku: `VC${stage}-${s}`, type: 'CARTRIDGE', nameAr: `مرحلة ${stage} ${s}`, price: 0, stage, ...(days_ && { replacementIntervalDays: days_ }) });
  check(`cartridge product keeps its stage (${stage})`, p?.stage === stage);
}
const cust = await call(A, 'POST', '/customers', { name: `عميل كارت ${s}`, phone: '01013' + s, address: { governorate: 'قنا', city: 'دشنا' } });
const dev = await call(A, 'POST', `/customers/${cust.id}/devices`, { modelName: '7 مراحل', addressId: cust.addresses[0].id });

async function startVisit(deviceId) {
  const sr = await call(A, 'POST', '/service-requests', { customerId: cust.id, addressId: cust.addresses[0].id, deviceId, kind: 'CARTRIDGE_REPLACEMENT' });
  await call(A, 'POST', `/service-requests/${sr.id}/assign`, { technicianId: tech.id, scheduledAt: new Date().toISOString() });
  await call(T, 'POST', `/technician/tasks/${sr.id}/status`, { status: 'ARRIVED' });
  await call(T, 'POST', `/technician/tasks/${sr.id}/status`, { status: 'IN_PROGRESS' });
  return sr;
}

// Visit 1: the set (stages 1–3) changed, normal readings.
const v1 = await startVisit(dev.id);
const task = await call(T, 'GET', `/technician/tasks/${v1.id}`);
check('task shows the membrane alert level', typeof task.membraneTdsAlert === 'number', `${task.membraneTdsAlert}`);
check('task carries device card data', Array.isArray(task.device?.tdsReadings) && 'installments' in task.device && Array.isArray(task.recentActivity));
const done1 = await call(T, 'POST', `/technician/tasks/${v1.id}/complete`, { stagesChanged: [3, 1, 2], tdsIn: 320, tdsOut: 25, notes: 'العميل مبسوط' });
check('no membrane alert on a normal reading', done1.membraneAlert === false);
let d = (await call(A, 'GET', `/customers/${cust.id}`)).devices.find((x) => x.id === dev.id);
const byStage = Object.fromEntries(d.cartridges.map((c) => [c.stage, c]));
check('stages 1–3 recorded', !!byStage[1] && !!byStage[2] && !!byStage[3], d.cartridges.map((c) => c.stage).join(','));
check('stage 1 due in ~3 months, stage 2 in ~6', Math.abs(days(byStage[1].nextDueAt) - 91) <= 1 && Math.abs(days(byStage[2].nextDueAt) - 183) <= 1,
  `${days(byStage[1].nextDueAt)} / ${days(byStage[2].nextDueAt)}`);
check('next maintenance = earliest stage due', Math.abs(days(done1.nextMaintenanceAt) - 91) <= 1, `${days(done1.nextMaintenanceAt)} days`);
check('salt reading saved on the visit', d.maintenance[0]?.tdsIn === 320 && d.maintenance[0]?.tdsOut === 25);
let log = await call(A, 'GET', `/customers/${cust.id}/activities`);
const line = log.items.find((a) => a.kind === 'MAINTENANCE');
check('visit written to the customer history', !!line && line.text.includes('المرحلة الأولى + المرحلة الثانية + المرحلة الثالثة') && line.text.includes('داخل 320 / خارج 25') && line.text.includes('العميل مبسوط'),
  JSON.stringify(line?.text));
check('history line signed by the technician', line?.staffName === `فني كارت ${s}`);

// Visit 2: only stage 1, high salt out → membrane alert.
const v2 = await startVisit(dev.id);
const done2 = await call(T, 'POST', `/technician/tasks/${v2.id}/complete`, { stagesChanged: [1], tdsIn: 300, tdsOut: Math.max(task.membraneTdsAlert, 1) + 20 });
check('membrane alert when salt out is high', done2.membraneAlert === (task.membraneTdsAlert > 0));
d = (await call(A, 'GET', `/customers/${cust.id}`)).devices.find((x) => x.id === dev.id);
check('stage 1 replaced, not duplicated', d.cartridges.filter((c) => c.stage === 1).length === 1 && d.cartridges.length === 3);
const t2 = await call(T, 'GET', `/technician/tasks/${v2.id}`);
check('task shows the latest readings first', t2.device.tdsReadings[0]?.tdsOut === Math.max(task.membraneTdsAlert, 1) + 20);

// Installments on a device without a plan, and readings on a visit without a device, are refused.
const v3 = await startVisit(dev.id);
await call(T, 'POST', `/technician/tasks/${v3.id}/complete`, { installmentCollected: 100 }, [400]);
const v4 = await startVisit(undefined);
await call(T, 'POST', `/technician/tasks/${v4.id}/complete`, { tdsOut: 30 }, [400]);
await call(T, 'POST', `/technician/tasks/${v4.id}/complete`, {});
