// Files, notifications, on-site address change, receipts, leads. Usage: node files-leads.mjs <adminPassword>
import { randomUUID } from 'node:crypto';

const BASE = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const s = Date.now().toString().slice(-6);
// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

async function call(token, method, path, body, expect = [200, 201, 204]) {
  const isForm = body instanceof FormData;
  const res = await fetch(path.startsWith('http') ? path : BASE + path, {
    method,
    headers: { ...(!isForm && body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    body: isForm ? body : body && JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  const data = res.status === 204 ? null : type.includes('json') ? await res.json() : { contentType: type, bytes: (await res.arrayBuffer()).byteLength };
  const ok = expect.includes(res.status);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path.replace(/sig=[^&]+/, 'sig=…')} → ${res.status}${ok && res.status < 400 ? '' : ' ' + JSON.stringify(data?.message ?? data)}`);
  if (!ok) process.exitCode = 1;
  return data;
}
const check = (label, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label} ${extra}`); if (!cond) process.exitCode = 1; };
const login = async (u, p) => (await call('', 'POST', '/auth/login', { username: u, password: p })).accessToken;
const form = (buf, name, purpose) => { const f = new FormData(); f.append('file', new Blob([buf]), name); f.append('purpose', purpose); return f; };

const A = await login('admin', process.argv[2]);

// Product image: public, served statically
const img = await call(A, 'POST', '/files', form(PNG, 'filter.png', 'product-image'));
check('product image gets public URL', !!img.url, img.url);
const served = await call('', 'GET', img.url);
check('public image served as PNG', served.contentType === 'image/png' && served.bytes === PNG.length);
await call(A, 'POST', '/files', form(Buffer.from('not an image'), 'x.png', 'product-image'), [400]);
const product = await call(A, 'POST', '/products', { sku: `IMG-${s}`, type: 'SPARE_PART', nameAr: 'وصلة خرطوم', price: 40, imageUrls: [img.url] });

// Technician + assigned visit → notification
const tech = await call(A, 'POST', '/technicians', {
 phone: '015' + String(Math.random()).slice(2, 10), name: `فني ملفات ${s}`, username: `files${s}`, password: 'Passw0rd!', code: `TX-${s}`, specializations: ['MAINTENANCE'] });
const other = await call(A, 'POST', '/technicians', {
 phone: '015' + String(Math.random()).slice(2, 10), name: `فني آخر ${s}`, username: `other${s}`, password: 'Passw0rd!', code: `TO-${s}`, specializations: ['MAINTENANCE'] });
const whs = await call(A, 'GET', '/inventory/warehouses');
const main = whs.find((w) => w.type === 'MAIN');
await call(A, 'POST', '/inventory/receipts', { warehouseId: main.id, items: [{ productId: product.id, quantity: 3 }] });
await call(A, 'POST', '/inventory/transfers', { fromWarehouseId: main.id, toWarehouseId: whs.find((w) => w.technicianId === tech.id).id, items: [{ productId: product.id, quantity: 2 }] });
const cust = await call(A, 'POST', '/customers', { name: `عميل ملفات ${s}`, phone: '01212345678', address: { governorate: 'الجيزة', city: 'الدقي', street: 'التحرير' } });
const sr = await call(A, 'POST', '/service-requests', { customerId: cust.id, addressId: cust.addresses[0].id, kind: 'FAULT_REPORT' });
await call(A, 'POST', `/service-requests/${sr.id}/assign`, { technicianId: tech.id });

const T = await login(`files${s}`, 'Passw0rd!');
const O = await login(`other${s}`, 'Passw0rd!');
const notes = await call(T, 'GET', '/notifications');
check('technician notified of new task', notes.unread === 1 && notes.items[0].title === 'مهمة جديدة', notes.items[0]?.body);
await call(T, 'POST', '/notifications/read-all');
check('read-all clears unread', (await call(T, 'GET', '/notifications')).unread === 0);

// Technicians can't upload public product images
await call(T, 'POST', '/files', form(PNG, 'p.png', 'product-image'), [403]);

// Visit photo + on-site address change
const photo = await call(T, 'POST', '/files', form(PNG, 'fault.png', 'attachment'));
check('private file has no public URL', photo.url === undefined);
await call(T, 'POST', `/technician/tasks/${sr.id}/attachments`, { fileId: photo.id }, [409]); // not on site yet
await call(T, 'POST', `/technician/tasks/${sr.id}/status`, { status: 'ARRIVED' });
await call(T, 'POST', `/technician/tasks/${sr.id}/attachments`, { fileId: photo.id });
await call(O, 'POST', `/technician/tasks/${sr.id}/attachments`, { fileId: photo.id }, [400]);
await call(T, 'PUT', `/technician/tasks/${sr.id}/address`, { governorate: 'الجيزة', city: 'المهندسين', street: 'شهاب', details: 'العميل نقل' });
const detail = await call(A, 'GET', `/service-requests/${sr.id}`);
check('visit moved to new address', detail.address.city === 'المهندسين');
check('admin sees visit photo', detail.attachments.length === 1);
const custDetail = await call(A, 'GET', `/customers/${cust.id}`);
check('customer keeps one active address (old archived)', custDetail.addresses.length === 1 && custDetail.addresses[0].city === 'المهندسين');

// Signed URLs for private files
await call(O, 'GET', `/files/${photo.id}/url`, undefined, [403]);
const link = await call(A, 'GET', `/files/${photo.id}/url`);
const raw = await call('', 'GET', link.url);
check('signed URL serves the file', raw.contentType === 'image/png');
await call('', 'GET', link.url.replace(/sig=.{4}/, 'sig=AAAA'), undefined, [403]);

// Transfer with a receipt image (must be the technician's own upload)
await call(T, 'POST', `/technician/tasks/${sr.id}/status`, { status: 'IN_PROGRESS' });
const receipt = await call(T, 'POST', '/files', form(PNG, 'instapay.png', 'receipt'));
const otherReceipt = await call(O, 'POST', '/files', form(PNG, 'x.png', 'receipt'));
await call(T, 'POST', `/technician/tasks/${sr.id}/invoice`, { idempotencyKey: randomUUID(), items: [{ productId: product.id, quantity: 1 }], payment: { method: 'BANK_TRANSFER', receiptFileId: otherReceipt.id } }, [400]);
const inv = await call(T, 'POST', `/technician/tasks/${sr.id}/invoice`, { idempotencyKey: randomUUID(), items: [{ productId: product.id, quantity: 1 }], payment: { method: 'BANK_TRANSFER', receiptFileId: receipt.id } });
const invDetail = await call(A, 'GET', `/invoices/${inv.id}`);
check('invoice payment carries receipt', invDetail.payments[0].receipt?.id === receipt.id);

// Leads
const lead = await call(T, 'POST', '/technician/leads', { customerName: 'جار العميل', phone: '01098765432', area: 'المهندسين', productId: product.id, notes: 'فلتره قديم', contactConsent: true });
await call(O, 'POST', '/technician/leads', { customerName: 'نفس الشخص', phone: '01098765432', contactConsent: true }, [409]);
await call(T, 'POST', '/technician/leads', { customerName: 'بدون موافقة', phone: '01055555555', contactConsent: false }, [400]);
const assignees = await call(A, 'GET', '/leads/assignees');
await call(A, 'PATCH', `/leads/${lead.id}`, { status: 'CONTACTED', assigneeId: assignees[0].id });
await call(A, 'PATCH', `/leads/${lead.id}`, { status: 'LOST' }, [400]);
await call(A, 'PATCH', `/leads/${lead.id}`, { status: 'WON', outcomeNote: 'دفع عربون 1000' });
const mine = await call(T, 'GET', '/technician/leads');
check('technician sees lead as WON', mine.items[0].status === 'WON');
const n2 = await call(T, 'GET', '/notifications');
check('referrer notified of the sale', n2.items.some((n) => n.title === 'تم البيع لعميل رشحته'));
const list = await call(A, 'GET', '/leads');
console.log('   leads by status:', JSON.stringify(list.byStatus));
