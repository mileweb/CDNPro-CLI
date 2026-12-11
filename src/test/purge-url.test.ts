import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { purgeUrlProblem, validatePurgeUrl } from '../cli/purge-url';
import { CliError } from '../cli/errors';

test('accepts the URL forms the API documents', () => {
  const ok = [
    'https://tf-qa-20261029.mwtrial.info/ncas5535/ab.jpg?x=1&y=2',
    'http://test.domain2.com/2.txt?q1=1&q2=3',
    'https://download.info/sun.jpg',
    'https://example.com/a%20b.jpg',
    'https://example.com/100%25.jpg',
  ];
  for (const url of ok) {
    assert.equal(purgeUrlProblem(url, 'file'), null, url);
  }
});

test('accepts wildcards in directory and regex URLs but not file URLs', () => {
  assert.equal(purgeUrlProblem('https://example.com/mydir/**', 'dir'), null);
  assert.equal(purgeUrlProblem('https://example.com/a*.jpg', 'dir'), null);
  assert.match(purgeUrlProblem('https://example.com/a*.jpg', 'file') ?? '', /must not contain "\*"/);
});

test('rejects a bare percent, a space, and non-ASCII characters', () => {
  assert.match(purgeUrlProblem('https://example.com/100%.jpg', 'file') ?? '', /%25/);
  assert.match(purgeUrlProblem('https://example.com/a b.jpg', 'file') ?? '', /percent-encode/);
  assert.match(purgeUrlProblem('https://example.com/图片.jpg', 'file') ?? '', /percent-encode/);
});

test('regex patterns may use any:// but file and dir URLs may not', () => {
  assert.equal(purgeUrlProblem('any://example.com/a\\..*', 'regex'), null);
  assert.match(purgeUrlProblem('any://example.com/a.jpg', 'file') ?? '', /http:\/\/ or https:\/\//);
  assert.match(purgeUrlProblem('any://example.com/dir/', 'dir') ?? '', /http:\/\/ or https:\/\//);
});

test('rejects a URL without an http(s) scheme, or one that is too long', () => {
  assert.match(purgeUrlProblem('example.com/a.jpg', 'file') ?? '', /http:\/\/ or https:\/\//);
  const long = 'https://example.com/' + 'a'.repeat(2048);
  assert.match(purgeUrlProblem(long, 'file') ?? '', /2048/);
});

test('validatePurgeUrl throws a VALIDATION error naming the flag', () => {
  assert.throws(
    () => validatePurgeUrl('https://example.com/a b.jpg', 'file', '--url'),
    (e: unknown) => e instanceof CliError && e.code === 'VALIDATION' && /--url/.test(e.message),
  );
  assert.doesNotThrow(() => validatePurgeUrl('https://example.com/a.jpg', 'file', '--url'));
});
