import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { configDirectory } from '../cli/json-store';
import { scheduleUpdateCheck } from '../cli/updater';
import { handleError, CliError, EXIT_CODES } from '../cli/errors';

// Point the update cache at a throwaway directory. The store is built on first
// use, so setting the environment at import time is enough. HOME and
// USERPROFILE cover the platforms where configDirectory() resolves the home
// directory itself (macOS) instead of reading a variable we set.
const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cdnpro-notifier-'));
process.env.APPDATA = cacheRoot;
process.env.XDG_CONFIG_HOME = cacheRoot;
process.env.HOME = cacheRoot;
process.env.USERPROFILE = cacheRoot;
const cacheFile = path.join(configDirectory(), 'update-notifier.json');
fs.mkdirSync(path.dirname(cacheFile), { recursive: true });

class ExitSignal extends Error {}

/** Run `fn`, capturing the exit code it asks for instead of ending the process. */
function captureExit(fn: () => void): { code: number; stdout: string; stderr: string } {
  const originalExit = process.exit;
  const originalOut = process.stdout.write;
  const originalErr = process.stderr.write;
  let stdout = '';
  let stderr = '';
  let code = -1;
  process.exit = ((value?: number) => {
    code = value ?? 0;
    throw new ExitSignal();
  }) as typeof process.exit;
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    fn();
  } catch (err) {
    if (!(err instanceof ExitSignal)) throw err;
  } finally {
    process.exit = originalExit;
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
  return { code, stdout, stderr };
}

/** Force the TTY flags, returning a function that restores them. */
function setTty(tty: { stdout?: boolean; stderr?: boolean }): () => void {
  const previousOut = process.stdout.isTTY;
  const previousErr = process.stderr.isTTY;
  if (tty.stdout !== undefined) process.stdout.isTTY = tty.stdout;
  if (tty.stderr !== undefined) process.stderr.isTTY = tty.stderr;
  return () => {
    process.stdout.isTTY = previousOut;
    process.stderr.isTTY = previousErr;
  };
}

function writeCache(value: unknown): void {
  fs.writeFileSync(cacheFile, typeof value === 'string' ? value : JSON.stringify(value));
}

test('a corrupt update cache does not fail the command', () => {
  writeCache('{ this is not json');
  const restore = setTty({ stdout: true });
  try {
    assert.doesNotThrow(() => scheduleUpdateCheck());
  } finally {
    restore();
  }
  // The damaged file is left alone rather than silently replaced.
  assert.equal(fs.readFileSync(cacheFile, 'utf8'), '{ this is not json');
});

test('a cache with the wrong value types does not fail the command', () => {
  // Valid JSON, wrong shape. JsonStore does not validate types, so these
  // values reach isNewer unless the caller checks them first.
  writeCache({ latestKnownVersion: 99, lastCheckTime: 0 });
  const restore = setTty({ stdout: true, stderr: true });
  try {
    assert.doesNotThrow(() => scheduleUpdateCheck());
  } finally {
    restore();
  }
});

test('no notice is printed when no newer version is known', () => {
  writeCache({ lastCheckTime: Date.now(), latestKnownVersion: '' });
  const restore = setTty({ stdout: true, stderr: true });
  try {
    scheduleUpdateCheck();
    const { code, stderr } = captureExit(() =>
      handleError(new CliError('NOT_FOUND', 'no such property')));
    assert.equal(code, EXIT_CODES.NOT_FOUND);
    assert.ok(!stderr.includes('Notice:'), stderr);
  } finally {
    restore();
  }
});

test('a failed command still shows the update notice in a TTY', () => {
  writeCache({ lastCheckTime: Date.now(), latestKnownVersion: '99.0.0' });
  const restore = setTty({ stdout: true, stderr: true });
  try {
    // The cache carries a fresh stamp, so this reads the known version
    // without spawning a registry worker.
    scheduleUpdateCheck();
    const { code, stderr } = captureExit(() =>
      handleError(new CliError('VALIDATION', 'bad body')));

    assert.equal(code, EXIT_CODES.VALIDATION);
    assert.match(stderr, /Error \[VALIDATION\]/);
    assert.match(stderr, /99\.0\.0 is available/);
    assert.ok(
      stderr.indexOf('Notice:') > stderr.indexOf('Error ['),
      'the notice follows the error text',
    );
  } finally {
    restore();
  }
});

test('the notice stays off a piped stderr', () => {
  writeCache({ lastCheckTime: Date.now(), latestKnownVersion: '99.0.0' });
  const restore = setTty({ stdout: true, stderr: false });
  try {
    scheduleUpdateCheck();
    const { stderr } = captureExit(() => handleError(new CliError('ERROR', 'boom')));
    assert.ok(!stderr.includes('Notice:'), stderr);
  } finally {
    restore();
  }
});

test('an unwritable update cache does not fail the command', {
  // A root user can write to a 0500 directory, and Windows ACLs do not map
  // onto chmod, so this check only means something for an unprivileged POSIX user.
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, () => {
  writeCache({ lastCheckTime: 0, latestKnownVersion: '' });
  const before = fs.readFileSync(cacheFile, 'utf8');
  const restore = setTty({ stdout: true });
  const dir = path.dirname(cacheFile);
  // The directory alone is not enough: JsonStore falls back to writing the
  // file in place when the temporary file cannot be created, so the file has
  // to be read-only as well for the write to fail.
  fs.chmodSync(cacheFile, 0o400);
  fs.chmodSync(dir, 0o500);
  try {
    assert.doesNotThrow(() => scheduleUpdateCheck());
    assert.equal(
      fs.readFileSync(cacheFile, 'utf8'),
      before,
      'an unwritable cache is left unchanged',
    );
  } finally {
    fs.chmodSync(dir, 0o700);
    fs.chmodSync(cacheFile, 0o600);
    restore();
  }
});
