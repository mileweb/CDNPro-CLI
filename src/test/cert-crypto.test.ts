import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  encryptPrivateKey,
  encryptBodyPrivateKey,
  isPemPrivateKey,
} from '../cli/cert-crypto';

// Known-answer vector produced independently with:
//   hex=$(printf %s "$DATE" | openssl dgst -sha256 -hmac "$SECRET" -hex)
//   openssl aes-128-cbc -base64 -A -nosalt -K ${hex:32:32} -iv ${hex:0:32}
const SECRET = 'test-secret';
const DATE = 'Thu, 01 Jan 2026 00:00:00 GMT';
const PEM =
  '-----BEGIN PRIVATE KEY-----\n' +
  'MIIBVAIBADANBgkqhkiG9w0BAQEFAASCAT4wggE6AgEAAkEA\n' +
  '-----END PRIVATE KEY-----\n';
const EXPECTED =
  'NMIjWSyLoUqtBcp+qUi9C2rqZCLastcx7r0Sc4dWOhf89VxtUQ0La0xd8l6VNsb0' +
  'G0T2LZQqOlynVWE5Ir4CDIhcfKyqSGpTmxR3247BsIbR5zsjkPlrGucLhTgOIXMi' +
  'BHdEaZ9CVLmP7lGFJoljgA==';

test('encryptPrivateKey matches the openssl reference derivation', () => {
  assert.equal(encryptPrivateKey(PEM, SECRET, DATE), EXPECTED);
});

test('encryption is deterministic for a Date and changes with it', () => {
  assert.equal(encryptPrivateKey(PEM, SECRET, DATE), encryptPrivateKey(PEM, SECRET, DATE));
  assert.notEqual(
    encryptPrivateKey(PEM, SECRET, DATE),
    encryptPrivateKey(PEM, SECRET, 'Thu, 01 Jan 2026 00:00:01 GMT'),
  );
});

test('isPemPrivateKey recognizes the common PEM key headers only', () => {
  for (const pem of [
    PEM,
    '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----\n',
    '-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----\n',
    '-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----\n',
  ]) {
    assert.equal(isPemPrivateKey(pem), true, pem.split('\n')[0]);
  }
  for (const other of ['RSA2048', 'ECC256', 'RSA2048\n', 'MIIBVAIBADANBgkq', '', null, undefined, 42]) {
    assert.equal(isPemPrivateKey(other), false, String(other));
  }
});

test('encryptBodyPrivateKey encrypts a plaintext key in a --file body', () => {
  const body = { name: 'c1', newVersion: { certificate: 'CERT', privateKey: PEM } };
  assert.equal(encryptBodyPrivateKey(body, SECRET, DATE), true);
  assert.equal(body.newVersion.privateKey, EXPECTED);
});

test('encryptBodyPrivateKey leaves self-signed and already-encrypted keys alone', () => {
  const selfSigned = { newVersion: { certificate: 'Generate', privateKey: 'RSA2048' } };
  assert.equal(encryptBodyPrivateKey(selfSigned, SECRET, DATE), false);
  assert.equal(selfSigned.newVersion.privateKey, 'RSA2048');

  const already = { newVersion: { privateKey: EXPECTED } };
  assert.equal(encryptBodyPrivateKey(already, SECRET, DATE), false);
  assert.equal(already.newVersion.privateKey, EXPECTED);
});

test('encryptBodyPrivateKey tolerates bodies without a new version', () => {
  assert.equal(encryptBodyPrivateKey(null, SECRET, DATE), false);
  assert.equal(encryptBodyPrivateKey('text', SECRET, DATE), false);
  assert.equal(encryptBodyPrivateKey({ caOnly: true }, SECRET, DATE), false);
});
