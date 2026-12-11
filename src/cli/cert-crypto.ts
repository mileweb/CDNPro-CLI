import * as crypto from 'crypto';

/**
 * Encrypt a PEM private key the way the CDN Pro API requires: AES-128-CBC with
 * the key and IV taken from the hex HMAC-SHA256 of the request's `Date` value,
 * keyed by the API secret key, then base64-encoded.
 *
 * The server recomputes this from the same Date header, so the caller must send
 * the Date that was used here (see `dateOverride` on the client).
 */
export function encryptPrivateKey(pemContent: string, secretKey: string, dateStr: string): string {
  const hmac = crypto.createHmac('sha256', secretKey);
  hmac.update(dateStr);
  const hexDigest = hmac.digest('hex');

  const ivHex = hexDigest.substring(0, 32);
  const keyHex = hexDigest.substring(32, 64);

  const cipher = crypto.createCipheriv(
    'aes-128-cbc',
    Buffer.from(keyHex, 'hex'),
    Buffer.from(ivHex, 'hex'),
  );
  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(pemContent, 'utf8')),
    cipher.final(),
  ]);
  return encrypted.toString('base64');
}

const PEM_PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/;

/** True for a plaintext PEM private key (PKCS#1, PKCS#8, EC, RSA, encrypted PEM). */
export function isPemPrivateKey(value: unknown): value is string {
  return typeof value === 'string' && PEM_PRIVATE_KEY_RE.test(value);
}

/**
 * Encrypt `newVersion.privateKey` when a full request body (`--file`) still
 * carries a plaintext PEM key.
 *
 * Values that are not PEM are left alone: `RSA2048`/`ECC256` ask the server to
 * generate a key, and a base64 string is treated as already encrypted.
 *
 * Returns true when the body was modified.
 */
export function encryptBodyPrivateKey(
  body: unknown,
  secretKey: string,
  dateStr: string,
): boolean {
  if (body === null || typeof body !== 'object') return false;
  const newVersion = (body as Record<string, unknown>)['newVersion'];
  if (newVersion === null || typeof newVersion !== 'object') return false;

  const version = newVersion as Record<string, unknown>;
  const privateKey = version['privateKey'];
  if (!isPemPrivateKey(privateKey)) return false;

  version['privateKey'] = encryptPrivateKey(privateKey, secretKey, dateStr);
  return true;
}
