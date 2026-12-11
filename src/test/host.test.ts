import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { normalizeHost } from '../cli/host';
import { CliError } from '../cli/errors';

const isConfigError = (e: unknown) => e instanceof CliError && e.code === 'CONFIG_ERROR';

test('normalizeHost strips an http(s) scheme and a trailing slash', () => {
  assert.equal(normalizeHost('https://ngapi-qa-acc.quantil.com'), 'ngapi-qa-acc.quantil.com');
  assert.equal(normalizeHost('HTTP://ngapi.cdnetworks.com/'), 'ngapi.cdnetworks.com');
  assert.equal(normalizeHost('  https://10.255.255.1:8443//  '), '10.255.255.1:8443');
});

test('normalizeHost leaves a bare host or host:port alone', () => {
  assert.equal(normalizeHost('ngapi.cdnetworks.com'), 'ngapi.cdnetworks.com');
  assert.equal(normalizeHost('localhost:8080'), 'localhost:8080');
  assert.equal(normalizeHost('127.0.0.1'), '127.0.0.1');
});

test('normalizeHost rejects a value that is not a host', () => {
  for (const bad of ['cdnpro auth status', 'https://ngapi.cdnetworks.com/api', '', '   ', '-bad.example', 'bad_.example']) {
    assert.throws(() => normalizeHost(bad), isConfigError, JSON.stringify(bad));
  }
});

test('normalizeHost rejects schemes other than http/https', () => {
  assert.throws(() => normalizeHost('ftp://ngapi.cdnetworks.com'), isConfigError);
});
