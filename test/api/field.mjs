// Field flow: custody issue → visit → invoice (idempotent) → stock & cash custody → handover → transfer verify → count → void.
// Usage: node field.mjs <adminPassword>
import { randomUUID } from 'node:crypto';

const BASE = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const s = Date.now().toString().slice(-6);

async function call(token, method, path, body, expect = [200, 201, 204]) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json();
  const ok = expect.includes(res.status);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path} → ${res.status}${ok && res.status < 400 ? '' : ' ' + JSON.stringify(data?.message ?? data)}`);
  if (!ok) process.exitCode = 1;
  return data;
}
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label} ${extra}`);
  if (!cond) process.exitCode = 1;
};
const login = async (u, p) => (await call('', 'POST', '/auth/login', { username: u, password: p })).accessToken;

const A = await login('admin', process.argv[2]);

// Setup: technician, product, main stock, custody
const tech = await call(A, 'POST', '/technicians', {
  phone: '015' + String(Math.random()).slice(2, 10), name: `فني ميداني ${s}`, username: `field${s}`, password: 'Passw0rd!', code: `TF-${s}`, specializations: ['MAINTENANCE'],
});
const cart = await call(A, 'POST', '/products', { sku: `CRT-${s}`, type: 'CARTRIDGE', nameAr: 'شمعة مرحلة أولى', price: 150, replacementIntervalDays: 90 });
const whs = await call(A, 'GET', '/inventory/warehouses');
const main = whs.find((w) => w.type === 'MAIN');
const techWh = whs.find((w) => w.technicianId === tech.id);
check('main + technician warehouses exist', !!main && !!techWh);

await call(A, 'POST', '/inventory/receipts', { warehouseId: main.id, items: [{ productId: cart.id, quantity: 10 }], note: 'فاتورة مورد 55' });
await call(A, 'POST', '/inventory/transfers', { fromWarehouseId: main.id, toWarehouseId: techWh.id, items: [{ productId: cart.id, quantity: 20 }] }, [409]);
await call(A, 'POST', '/inventory/transfers', { fromWarehouseId: main.id, toWarehouseId: techWh.id, items: [{ productId: cart.id, quantity: 5 }] });

// Customer + two visits assigned to the technician
const cust = await call(A, 'POST', '/customers', { name: `عميل ميداني ${s}`, phone: '01112345678', address: { governorate: 'القاهرة', city: 'المعادي' } });
const mkSr = async () => {
  const sr = await call(A, 'POST', '/service-requests', { customerId: cust.id, addressId: cust.addresses[0].id, kind: 'CARTRIDGE_REPLACEMENT' });
  await call(A, 'POST', `/service-requests/${sr.id}/assign`, { technicianId: tech.id, scheduledAt: new Date().toISOString() });
  return sr;
};
const sr1 = await mkSr();
const sr2 = await mkSr();

// Technician app
const T = await login(`field${s}`, 'Passw0rd!');
await call(T, 'GET', '/customers', undefined, [403]);
await call(A, 'GET', '/technician/tasks', undefined, [403]);
const me = await call(T, 'GET', '/technician/me');
check('technician sees 2 open tasks', me.stats.open === 2, JSON.stringify(me.stats));

await call(T, 'POST', `/technician/tasks/${sr1.id}/status`, { status: 'IN_PROGRESS' }, [409]); // can't skip arrival
await call(T, 'POST', `/technician/tasks/${sr1.id}/status`, { status: 'ON_THE_WAY' });
await call(T, 'POST', `/technician/tasks/${sr1.id}/status`, { status: 'ARRIVED' });
const key1 = randomUUID();
const cashBody = { idempotencyKey: key1, items: [{ productId: cart.id, quantity: 2 }], payment: { method: 'CASH' } };
await call(T, 'POST', `/technician/tasks/${sr1.id}/invoice`, cashBody, [409]); // not started yet
await call(A, 'POST', `/service-requests/${sr1.id}/assign`, { technicianId: tech.id, reason: 'x' }, [409]); // office can't touch it now
await call(T, 'POST', `/technician/tasks/${sr1.id}/status`, { status: 'IN_PROGRESS' });

const inv1 = await call(T, 'POST', `/technician/tasks/${sr1.id}/invoice`, cashBody);
check('invoice priced from catalog', Number(inv1.total) === 300, `total=${inv1.total} number=${inv1.number}`);
const replay = await call(T, 'POST', `/technician/tasks/${sr1.id}/invoice`, cashBody);
check('same idempotency key returns same invoice', replay.id === inv1.id);
await call(T, 'POST', `/technician/tasks/${sr1.id}/invoice`, { ...cashBody, idempotencyKey: randomUUID() }, [409]);

let custody = await call(T, 'GET', '/technician/custody');
check('custody stock 5 → 3', custody.products.find((p) => p.id === cart.id)?.quantity === 3);
check('cash in hand 300', Number(custody.cash.inHand) === 300, JSON.stringify(custody.cash));
await call(T, 'POST', `/technician/tasks/${sr1.id}/complete`, { notes: 'تم تغيير الشمعة' });

// Not enough custody for 4 cartridges on visit 2 → nothing is written
await call(T, 'POST', `/technician/tasks/${sr2.id}/status`, { status: 'ARRIVED' });
await call(T, 'POST', `/technician/tasks/${sr2.id}/status`, { status: 'IN_PROGRESS' });
await call(T, 'POST', `/technician/tasks/${sr2.id}/invoice`, { idempotencyKey: randomUUID(), items: [{ productId: cart.id, quantity: 4 }], payment: { method: 'CASH' } }, [409]);
const afterFail = await call(A, 'GET', `/invoices?search=${encodeURIComponent(cust.name)}`);
check('failed invoice rolled back completely', afterFail.total === 1, `invoices=${afterFail.total}`);

// Transfer payment: needs a reference, then office verification
await call(T, 'POST', `/technician/tasks/${sr2.id}/invoice`, { idempotencyKey: randomUUID(), items: [{ productId: cart.id, quantity: 1 }], payment: { method: 'BANK_TRANSFER' } }, [400]);
const inv2 = await call(T, 'POST', `/technician/tasks/${sr2.id}/invoice`, { idempotencyKey: randomUUID(), items: [{ productId: cart.id, quantity: 1 }], payment: { method: 'BANK_TRANSFER', reference: 'IPN-778899' } });
check('transfer waits for verification', inv2.payments[0].status === 'PENDING_VERIFICATION');
custody = await call(T, 'GET', '/technician/custody');
check('transfer is not cash in hand', Number(custody.cash.inHand) === 300);
const pending = await call(A, 'GET', '/payments?status=PENDING_VERIFICATION');
const pay2 = pending.items.find((p) => p.invoice.id === inv2.id);
await call(A, 'POST', `/payments/${pay2.id}/verify`, { approve: true });
await call(A, 'POST', `/payments/${pay2.id}/verify`, { approve: true }, [409]);

// Cash handover: technician submits, can't over-claim, office approves
const h1 = await call(T, 'POST', '/technician/cash-handovers', { amount: 200 });
await call(T, 'POST', '/technician/cash-handovers', { amount: 200 }, [409]);
await call(A, 'POST', `/custody/handovers/${h1.id}/review`, { approve: true });
custody = await call(T, 'GET', '/technician/custody');
check('cash after handover 100', Number(custody.cash.inHand) === 100, JSON.stringify(custody.cash));

// Stock count on technician custody: system 2, counted 1 → one adjustment
const count = await call(A, 'POST', '/inventory/counts', { warehouseId: techWh.id, lines: [{ productId: cart.id, countedQuantity: 1 }], note: 'جرد شهري' });
check('count found -1', count.lines[0].expected === 2 && count.lines[0].difference === -1, JSON.stringify(count.lines));

// Void the transfer invoice: stock returns to custody
await call(A, 'POST', `/invoices/${inv2.id}/void`, { reason: 'خطأ في الفاتورة' });
await call(A, 'POST', `/invoices/${inv2.id}/void`, { reason: 'مرة تانية' }, [409]);
custody = await call(T, 'GET', '/technician/custody');
check('void returned 1 unit to custody (1 → 2)', custody.products.find((p) => p.id === cart.id)?.quantity === 2);

const ledger = await call(A, 'GET', `/inventory/movements?warehouseId=${techWh.id}&productId=${cart.id}`);
console.log('   custody ledger:', ledger.items.map((m) => `${m.type} ${m.signedQuantity > 0 ? '+' : ''}${m.signedQuantity}`).reverse().join(' | '));
const cashOverview = await call(A, 'GET', '/custody/cash');
console.log('   cash overview:', JSON.stringify(cashOverview.find((c) => c.technicianId === tech.id)));
