// End-to-end API checks against a running server and a disposable database (they create real records).
//   ADMIN_PASSWORD=... node test/api/run-all.mjs          (or: npm run test:api)
//   API_URL=http://host:3000/api/v1 to target another server.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const password = process.env.ADMIN_PASSWORD ?? process.env.SEED_ADMIN_PASSWORD;
if (!password) {
  console.error('Set ADMIN_PASSWORD (the seeded admin password).');
  process.exit(1);
}
const dir = dirname(fileURLToPath(import.meta.url));
let failed = 0;
for (const suite of ['dispatch', 'field', 'files-leads', 'customer', 'maintenance', 'visit-card', 'follow-ups', 'installments', 'customer-card']) {
  let out = '';
  let crashed = false;
  try {
    out = execFileSync(process.execPath, [join(dir, `${suite}.mjs`), password], { encoding: 'utf8', env: process.env });
  } catch (e) {
    out = String(e.stdout ?? '') + String(e.stderr ?? '');
    crashed = true;
  }
  const pass = (out.match(/^PASS/gm) ?? []).length;
  const fail = (out.match(/^FAIL/gm) ?? []).length;
  if (fail || crashed) failed++;
  console.log(`${fail || crashed ? '✗' : '✓'} ${suite}: ${pass} passed, ${fail} failed${crashed ? ' — CRASHED' : ''}`);
  if (crashed) console.log(out.split(String.fromCharCode(10)).filter((l) => !l.startsWith('PASS')).slice(0, 8).map((l) => '   ' + l).join(String.fromCharCode(10)));
  for (const line of out.split('\n').filter((l) => l.startsWith('FAIL'))) console.log('   ' + line);
}
process.exit(failed ? 1 : 0);
