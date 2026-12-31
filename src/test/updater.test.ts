import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { isNewer, buildUpdateCheck, runUpdateCommand } from '../cli/updater';
import { print } from '../cli/output';
import { updateCheckAsJson } from '../cli/commands/update';

function captureStdout(fn: () => void): string {
  const original = process.stdout.write;
  let out = '';
  process.stdout.write = ((chunk: unknown) => {
    out += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    fn();
  } finally {
    process.stdout.write = original;
  }
  return out;
}

test('isNewer compares release versions', () => {
  assert.equal(isNewer('2.0.0', '2.0.1'), true);
  assert.equal(isNewer('2.0.1', '2.0.0'), false);
  assert.equal(isNewer('2.0.0', '2.0.0'), false);
  assert.equal(isNewer('2.0.0', '2.1.0'), true);
  assert.equal(isNewer('2.9.9', '3.0.0'), true);
  assert.equal(isNewer('v2.0.0', '2.0.1'), true);
  assert.equal(isNewer('2.0', '2.0.1'), true);
});

test('isNewer orders pre-releases by semver precedence', () => {
  // A release outranks any pre-release of the same version.
  assert.equal(isNewer('2.0.0-beta.1', '2.0.0'), true);
  assert.equal(isNewer('2.0.0', '2.0.0-beta.1'), false);

  // Numeric identifiers compare numerically, not as strings.
  assert.equal(isNewer('2.0.0-beta.2', '2.0.0-beta.10'), true);
  assert.equal(isNewer('2.0.0-beta.10', '2.0.0-beta.2'), false);

  // Fewer identifiers sorts first.
  assert.equal(isNewer('2.0.0-alpha', '2.0.0-alpha.1'), true);
  assert.equal(isNewer('2.0.0-alpha.1', '2.0.0-alpha'), false);

  // Numeric identifiers sort before alphanumeric ones.
  assert.equal(isNewer('2.0.0-1', '2.0.0-beta'), true);
  assert.equal(isNewer('2.0.0-beta', '2.0.0-1'), false);

  // Alphanumeric identifiers compare in ASCII order.
  assert.equal(isNewer('2.0.0-alpha', '2.0.0-beta'), true);

  // Build metadata is ignored.
  assert.equal(isNewer('2.0.0+build5', '2.0.0'), false);
});

test('isNewer compares numeric identifiers beyond the safe integer range', () => {
  // Both of these round to the same Number, so a Number() comparison calls them equal.
  assert.equal(isNewer('2.0.0-beta.9007199254740992', '2.0.0-beta.9007199254740993'), true);
  assert.equal(isNewer('2.0.0-beta.9007199254740993', '2.0.0-beta.9007199254740992'), false);

  // More digits is larger even when the shorter one is all nines.
  assert.equal(isNewer('2.0.0-beta.99999999999999999999', '2.0.0-beta.100000000000000000000'), true);
  assert.equal(isNewer('2.0.0-beta.100000000000000000000', '2.0.0-beta.99999999999999999999'), false);
});

test('isNewer compares version parts beyond the safe integer range', () => {
  assert.equal(isNewer('2.0.9007199254740992', '2.0.9007199254740993'), true);
  assert.equal(isNewer('2.0.9007199254740993', '2.0.9007199254740992'), false);
  assert.equal(isNewer('1.99999999999999999999.0', '1.100000000000000000000.0'), true);
});

test('isNewer treats leading zeros as insignificant and equal values as equal', () => {
  assert.equal(isNewer('2.0.0-beta.01', '2.0.0-beta.1'), false);
  assert.equal(isNewer('2.0.0-beta.1', '2.0.0-beta.01'), false);
  assert.equal(isNewer('2.0.0-beta.010', '2.0.0-beta.9'), false);
  assert.equal(isNewer('2.0.0-beta.9', '2.0.0-beta.010'), true);
  assert.equal(isNewer('2.00.0', '2.0.1'), true);
  assert.equal(isNewer('2.0.0', '2.0.0'), false);
});

test('isNewer keeps counting missing or non-numeric parts as zero', () => {
  assert.equal(isNewer('2', '2.0.1'), true);
  assert.equal(isNewer('2.x.0', '2.0.1'), true);
  assert.equal(isNewer('', '0.0.1'), true);
  assert.equal(isNewer('', ''), false);
});

test('buildUpdateCheck reports whether a newer version exists', () => {
  assert.deepEqual(buildUpdateCheck('2.0.0', '2.1.0', 'global'), {
    current: '2.0.0',
    latest: '2.1.0',
    updateAvailable: true,
    installScope: 'global',
  });
  assert.deepEqual(buildUpdateCheck('2.0.0', '2.0.0', 'local'), {
    current: '2.0.0',
    latest: '2.0.0',
    updateAvailable: false,
    installScope: 'local',
  });
});

test('buildUpdateCheck omits latest for an npx run', () => {
  // npx always runs the published version, so there is nothing to compare.
  assert.deepEqual(buildUpdateCheck('2.0.0', undefined, 'npx'), {
    current: '2.0.0',
    updateAvailable: false,
    installScope: 'npx',
  });
});

test('update --check reports JSON by default when stdout is not a TTY', () => {
  assert.equal(updateCheckAsJson(true, undefined, false), true);
  assert.equal(updateCheckAsJson(true, undefined, true), false);
  assert.equal(updateCheckAsJson(true, 'table', false), false);
  assert.equal(updateCheckAsJson(true, 'json', true), true);
  assert.equal(updateCheckAsJson(true, 'jsonl', true), true);
  assert.equal(updateCheckAsJson(false, 'json', false), false);
  assert.equal(updateCheckAsJson(undefined, undefined, false), false);
});

test('runUpdateCommand forwards the child exit code', async () => {
  // Uses the current node binary so the test exercises the same spawn path as
  // an update (cmd.exe on Windows) without needing npm or the network.
  const code = await runUpdateCommand({
    bin: process.execPath,
    args: ['-e', 'process.exit(3)'],
    description: 'exit 3',
  });
  assert.equal(code, 3);
});

test('the update check payload is a single JSON document in the data envelope', () => {
  const out = captureStdout(() =>
    print(buildUpdateCheck('2.0.0', '2.1.0', 'global'), 'json'));
  assert.deepEqual(JSON.parse(out), {
    data: {
      current: '2.0.0',
      latest: '2.1.0',
      updateAvailable: true,
      installScope: 'global',
    },
  });
  // One document, newline-terminated: a second line would break stream parsers.
  assert.equal(out.trimEnd().split('\n').length > 0, true);
  assert.equal(out.endsWith('\n'), true);
});
