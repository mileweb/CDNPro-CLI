import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { JsonStore, configDirectory } from '../cli/json-store';

interface Shape extends Record<string, unknown> {
  defaultProfile: string;
  profiles: Record<string, { host: string }>;
}

const DEFAULTS: Shape = { defaultProfile: 'default', profiles: {} };

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cdnpro-store-'));
}

test('a missing file reads as the defaults and is not created by reads', () => {
  const dir = path.join(tempDir(), 'nested');
  const store = new JsonStore<Shape>('config', DEFAULTS, dir);
  assert.equal(store.get('defaultProfile'), 'default');
  assert.deepEqual(store.get('profiles'), {});
  assert.equal(fs.existsSync(store.path), false);
});

test('set creates the directory and writes tab-indented JSON, as conf did', () => {
  const dir = path.join(tempDir(), 'nested');
  const store = new JsonStore<Shape>('config', DEFAULTS, dir);
  store.set('profiles', { qa: { host: 'qa.example' } });
  assert.equal(
    fs.readFileSync(store.path, 'utf8'),
    '{\n\t"profiles": {\n\t\t"qa": {\n\t\t\t"host": "qa.example"\n\t\t}\n\t}\n}',
  );
  assert.deepEqual(store.get('profiles'), { qa: { host: 'qa.example' } });
  assert.equal(store.get('defaultProfile'), 'default');
});

test('a file written by conf@9 is read and its other keys are kept', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ defaultProfile: 'prod', profiles: { prod: { host: 'p.example' } } }, null, '\t'),
  );
  const store = new JsonStore<Shape>('config', DEFAULTS, dir);
  assert.equal(store.get('defaultProfile'), 'prod');
  store.set('defaultProfile', 'qa');
  assert.deepEqual(JSON.parse(fs.readFileSync(store.path, 'utf8')), {
    defaultProfile: 'qa',
    profiles: { prod: { host: 'p.example' } },
  });
});

test('mutating a returned default does not change the defaults', () => {
  const store = new JsonStore<Shape>('config', DEFAULTS, tempDir());
  store.get('profiles')['x'] = { host: 'x.example' };
  assert.deepEqual(store.get('profiles'), {});
  assert.deepEqual(DEFAULTS.profiles, {});
});

test('rewriting keeps the permissions of an existing file', { skip: process.platform === 'win32' }, () => {
  const store = new JsonStore<Shape>('config', DEFAULTS, tempDir());
  store.set('defaultProfile', 'a');
  fs.chmodSync(store.path, 0o600);
  store.set('defaultProfile', 'b');
  assert.equal(fs.statSync(store.path).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(store.path)), ['config.json']);
});

test('a file that is not valid JSON is an error and is left as it was', () => {
  const dir = tempDir();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '{ damaged');
  const store = new JsonStore<Shape>('config', DEFAULTS, dir);
  assert.throws(() => store.get('defaultProfile'), SyntaxError);
  assert.throws(() => store.set('defaultProfile', 'x'), SyntaxError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ damaged');
});

test('configDirectory is the conf@9 location for this platform', () => {
  const dir = configDirectory();
  if (process.platform === 'darwin') {
    assert.equal(dir, path.join(os.homedir(), 'Library', 'Preferences', 'cdnpro-nodejs'));
  } else if (process.platform === 'win32') {
    assert.ok(dir.endsWith(path.join('cdnpro-nodejs', 'Config')), dir);
  } else {
    const base = process.env['XDG_CONFIG_HOME'] || path.join(os.homedir(), '.config');
    assert.equal(dir, path.join(base, 'cdnpro-nodejs'));
  }
});
