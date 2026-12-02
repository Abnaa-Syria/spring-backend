// Call-center follow-up list: segments, call outcomes, booking a visit from a call.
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
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const A = (await call('', 'POST', '/auth/login', { username: 'admin', password: process.argv[2] })).accessToken;
async function customerWithDevice(tag, installedAt) {
  const phone = `0109${s}${tag}`.slice(0, 11);
  const c = await call(A, 'POST', '/customers', { name: `عميل متابعة ${tag} ${s}`, phone, address: { governorate: 'قنا', city: 'دشنا', area: `قرية ${s}` } });
  const d = await call(A, 'POST', `/customers/${c.id}/devices`, { modelName: '7 مراحل', addressId: c.addresses[0].id, installedAt, nextMaintenanceAt: day(-1) });
  return { c, d, phone };
}
const find = async (segment, phone) => (await call(A, 'GET', `/follow-ups?segment=${segment}&search=${phone}`)).items;

const a = await customerWithDevice('1', day(-90));
let list = await call(A, 'GET', `/follow-ups?search=${a.phone}`);
check('recently installed device is on the active list', list.items.some((x) => x.id === a.d.id), JSON.stringify(list.counts));
check('row carries customer, area and last contact', list.items[0]?.customer?.phone === a.phone && list.items[0]?.address?.area === `قرية ${s}`);
const byArea = await call(A, 'GET', `/follow-ups?area=${encodeURIComponent(`قرية ${s}`)}`);
check('filter by village', byArea.items.length >= 1 && byArea.items.every((x) => x.address.area === `قرية ${s}`));

await call(A, 'POST', `/follow-ups/${a.d.id}/outcome`, { outcome: 'POSTPONED' }, [400]);
await call(A, 'POST', `/follow-ups/${a.d.id}/outcome`, { outcome: 'POSTPONED', followUpAt: day(-2) }, [400]);
const na = await call(A, 'POST', `/follow-ups/${a.d.id}/outcome`, { outcome: 'NO_ANSWER' });
check('no answer → call again in 2 days', Math.round((new Date(na.followUpAt) - Date.now()) / 86400000) === 2);
check('leaves the active list', !(await find('active', a.phone)).some((x) => x.id === a.d.id));
check('shows under postponed', (await find('postponed', a.phone)).some((x) => x.id === a.d.id));
let log = await call(A, 'GET', `/customers/${a.c.id}/activities`);
check('call written to the history', log.items[0]?.text === 'تم الاتصال: مش بيرد' && log.items[0]?.kind === 'FOLLOW_UP');

// Booking a visit from the call
const b = await customerWithDevice('2', day(-60));
const booked = await call(A, 'POST', `/follow-ups/${b.d.id}/outcome`, { outcome: 'BOOKED', note: 'السبت الصبح', booking: { preferredDate: day(3), preferredSlot: '09:00-12:00' } });
check('visit booked from the call', !!booked.serviceRequest?.number, booked.serviceRequest?.number);
const sr = await call(A, 'GET', `/service-requests/${booked.serviceRequest.id}`);
check('booked visit is for the device, from the office', sr.deviceId === b.d.id && sr.source === 'OFFICE' && sr.kind === 'CARTRIDGE_REPLACEMENT');
check('device with an open visit is off the list', !(await find('active', b.phone)).some((x) => x.id === b.d.id));
log = await call(A, 'GET', `/customers/${b.c.id}/activities`);
check('history names the booked visit', log.items[0]?.text.includes(booked.serviceRequest.number) && log.items[0]?.text.includes('السبت الصبح'));

// Dormant → active after any contact; switched company → off the list for good
const c = await customerWithDevice('3', day(-2000));
check('old device with no contact is dormant', (await find('dormant', c.phone)).some((x) => x.id === c.d.id));
await call(A, 'POST', `/customers/${c.c.id}/activities`, { kind: 'NOTE', text: 'العميل اتصل يسأل' });
check('any contact makes it active again', (await find('active', c.phone)).some((x) => x.id === c.d.id));
await call(A, 'POST', `/follow-ups/${c.d.id}/outcome`, { outcome: 'SWITCHED_COMPANY' });
const dev = (await call(A, 'GET', `/customers/${c.c.id}`)).devices[0];
check('switched company → device inactive', dev.status === 'INACTIVE');
check('…and off every list', !(await find('active', c.phone)).length && !(await find('postponed', c.phone)).length && !(await find('dormant', c.phone)).length);
