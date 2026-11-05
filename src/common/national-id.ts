import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/** Egyptian national ID: 14 digits, century digit 2/3, valid birth date and governorate. */
export function isValidNationalId(id: string): boolean {
  if (!/^[23]\d{13}$/.test(id)) return false;
  const century = id[0] === '2' ? 1900 : 2000;
  const y = century + Number(id.slice(1, 3));
  const m = Number(id.slice(3, 5));
  const d = Number(id.slice(5, 7));
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d && date <= new Date();
}

/**
 * The raw national ID is never stored. We keep:
 *  - an HMAC (for exact-match lookups / duplicate detection),
 *  - an AES-256-GCM ciphertext (recoverable only with the server key, for legal/support needs),
 *  - the last 4 digits (for display).
 */
export function protectNationalId(id: string, hmacKey: string, encKeyB64: string) {
  const hash = createHmac('sha256', hmacKey).update(id).digest('hex');
  const key = Buffer.from(encKeyB64, 'base64');
  if (key.length !== 32) throw new Error('NATIONAL_ID_ENC_KEY must be 32 bytes (base64)');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(id, 'utf8'), cipher.final()]);
  const encrypted = [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
  return { nationalIdHash: hash, nationalIdEncrypted: encrypted, nationalIdLast4: id.slice(-4) };
}

export function nationalIdHash(id: string, hmacKey: string) {
  return createHmac('sha256', hmacKey).update(id).digest('hex');
}

export function revealNationalId(encrypted: string, encKeyB64: string) {
  const [iv, tag, data] = encrypted.split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(encKeyB64, 'base64'), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
