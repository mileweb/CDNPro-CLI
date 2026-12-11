import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { normalizeHost, splitHostPort } from '../cli/host';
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

test('normalizeHost rejects an out-of-range port before a profile is saved', () => {
  for (const bad of ['localhost:0', 'localhost:70000', 'https://localhost:99999/']) {
    assert.throws(() => normalizeHost(bad), isConfigError, bad);
  }
});

test('normalizeHost rejects schemes other than http/https', () => {
  assert.throws(() => normalizeHost('ftp://ngapi.cdnetworks.com'), isConfigError);
});

test('splitHostPort separates a port from the host name', () => {
  assert.deepEqual(splitHostPort('ngapi.cdnetworks.com'), { host: 'ngapi.cdnetworks.com' });
  assert.deepEqual(splitHostPort('localhost:8443'), { host: 'localhost', port: 8443 });
  assert.deepEqual(splitHostPort('127.0.0.1:80'), { host: '127.0.0.1', port: 80 });
});

test('splitHostPort rejects an out-of-range port', () => {
  for (const bad of ['host:0', 'host:65536', 'host:99999']) {
    assert.throws(() => splitHostPort(bad), isConfigError, bad);
  }
});
