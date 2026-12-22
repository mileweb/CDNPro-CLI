import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { Command } from 'commander';
import { registerAllCommands } from '../cli/register-commands';

const main = path.resolve(__dirname, '..', 'cli', 'main.js');

function run(...args: string[]): { code: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [main, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/**
 * Run the CLI with stdout/stderr pretending to be a TTY. Node's `-e` treats
 * the first argument as a script path, so the CLI's argv is passed through an
 * environment variable instead.
 */
function runWithTty(...args: string[]): { code: number | null; stdout: string; stderr: string } {
  const script = [
    "Object.defineProperty(process.stdout, 'isTTY', { value: true });",
    "Object.defineProperty(process.stderr, 'isTTY', { value: true });",
    "process.argv = ['node', 'cdnpro', ...JSON.parse(process.env.CDNPRO_TEST_ARGS || '[]')];",
    `require(${JSON.stringify(main)});`,
  ].join('\n');
  const res = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CDNPRO_TEST_ARGS: JSON.stringify(args), FORCE_COLOR: '0' },
  });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

test('non-TTY: unknown option exits 4 with a JSON envelope and nothing on stderr', () => {
  const res = run('property', 'list', '--bogus');
  assert.equal(res.code, 4);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    error: { code: 'VALIDATION', message: "unknown option '--bogus'" },
  });
});

test('non-TTY: missing positional argument exits 4 with a JSON envelope', () => {
  const res = run('property', 'get');
  assert.equal(res.code, 4);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    error: { code: 'VALIDATION', message: "missing required argument 'id'" },
  });
});

test('non-TTY: a command without its subcommand exits 1 with a JSON envelope', () => {
  const res = run('property');
  assert.equal(res.code, 1);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    error: {
      code: 'ERROR',
      message: "Missing subcommand for 'property'. Run `cdnpro property --help` to see available commands.",
    },
  });
});

test('non-TTY: unknown top-level and subcommands exit 1 with a JSON envelope', () => {
  const top = run('bogus');
  assert.equal(top.code, 1);
  assert.equal(top.stderr, '');
  assert.equal(JSON.parse(top.stdout).error.code, 'ERROR');
  assert.match(JSON.parse(top.stdout).error.message, /Unknown command: bogus/);

  const sub = run('auth', 'bogus');
  assert.equal(sub.code, 1);
  assert.equal(sub.stderr, '');
  assert.equal(JSON.parse(sub.stdout).error.code, 'ERROR');
  assert.match(JSON.parse(sub.stdout).error.message, /unknown command 'bogus'/);
});

test('--help and --version still exit 0', () => {
  const help = run('--help');
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^Usage: cdnpro \[options\] \[command\]/);

  const version = run('--version');
  assert.equal(version.code, 0);
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test('resolved schema output is compact single-line JSON when piped', () => {
  const res = run('schema', 'property', 'list');
  assert.equal(res.code, 0);
  assert.equal(res.stderr, '');
  assert.equal(res.stdout.endsWith('\n'), true);
  const body = res.stdout.slice(0, -1);
  assert.equal(body.includes('\n'), false, 'piped schema output should be one line');
  const parsed = JSON.parse(body);
  assert.equal(parsed.operation, 'getPropertyList');
  assert.equal(parsed.method, 'GET');
  assert.equal(parsed.path, '/cdn/properties');
});

test('schema listings honor --output json / jsonl', () => {
  const all = run('schema', '-o', 'json');
  assert.equal(all.code, 0);
  assert.equal(all.stderr, '');
  const allData = JSON.parse(all.stdout).data;
  assert.ok(Array.isArray(allData));
  const property = allData.find((r: { resource: string }) => r.resource === 'property');
  assert.deepEqual(property.operations, ['create', 'delete', 'get', 'list', 'update']);

  const one = run('schema', 'property', '-o', 'json');
  assert.equal(one.code, 0);
  assert.deepEqual(JSON.parse(one.stdout), {
    data: { resource: 'property', operations: ['create', 'delete', 'get', 'list', 'update'] },
  });

  const oneLine = run('schema', 'property', '-o', 'jsonl');
  assert.equal(oneLine.code, 0);
  assert.equal(oneLine.stdout.trim().split('\n').length, 1);
  assert.deepEqual(JSON.parse(oneLine.stdout), {
    resource: 'property',
    operations: ['create', 'delete', 'get', 'list', 'update'],
  });

  const allLines = run('schema', '-o', 'jsonl');
  assert.equal(allLines.code, 0);
  const lines = allLines.stdout.trim().split('\n');
  assert.equal(lines.length, allData.length);
  assert.equal(JSON.parse(lines[0]).resource, 'admin-api-account');
});

test('schema listings stay plain text by default', () => {
  const res = run('schema');
  assert.equal(res.code, 0);
  assert.match(res.stdout, /Available resources and operations:/);
});

test('schema errors use the error envelope with the right exit code', () => {
  const unknown = run('schema', 'bogus', 'x');
  assert.equal(unknown.code, 1);
  assert.equal(unknown.stderr, '');
  const unknownErr = JSON.parse(unknown.stdout).error;
  assert.equal(unknownErr.code, 'ERROR');
  assert.equal(unknownErr.message, "Unknown resource: 'bogus'");
  assert.ok(Array.isArray(unknownErr.details.availableResources));

  const badDirection = run('schema', 'property', 'list', '--direction', 'nope');
  assert.equal(badDirection.code, 4);
  assert.equal(badDirection.stderr, '');
  assert.deepEqual(JSON.parse(badDirection.stdout), {
    error: {
      code: 'VALIDATION',
      message: "Invalid --direction value: 'nope'",
      details: { cliFlag: '--direction', allowedValues: ['request', 'response', 'both'] },
    },
  });
});

test('no command advertises an optional positional argument unless it is genuinely optional', () => {
  const root = new Command().name('cdnpro');
  registerAllCommands(root);

  const checked: string[] = [];
  const problems: string[] = [];
  const walk = (cmd: Command, trail: string[]): void => {
    for (const child of cmd.commands) {
      const parts = [...trail, child.name()];
      const label = parts.join(' ');
      const optional = child.registeredArguments.filter(a => !a.required);
      if (optional.length > 0 && child.registeredArguments.length > 0) {
        if (label === 'schema') {
          // Genuinely optional: with no arguments it lists the resources.
          if (!/\[resource\] \[operation\]/.test(cmd.createHelp().subcommandTerm(child))) {
            problems.push(`${label}: lost its optional markers`);
          }
        } else {
          checked.push(label);
          const argText = child.registeredArguments.map(a => `<${a.name()}>`).join(' ');
          // The command's own help.
          const usage = child.helpInformation().split('\n')[0];
          if (usage !== `Usage: cdnpro ${label} [options] ${argText}`) {
            problems.push(`${label}: usage line is "${usage}"`);
          }
          // The parent's "Commands:" listing (what `cdnpro property --help` shows).
          const term = cmd.createHelp().subcommandTerm(child);
          if (/\[(?!options\])/.test(term) || !term.endsWith(argText)) {
            problems.push(`${label}: parent listing shows "${term}"`);
          }
        }
      }
      walk(child, parts);
    }
  };
  walk(root, []);

  assert.deepEqual(problems, []);
  // Guard against the walk silently matching nothing.
  for (const expected of [
    'property update',
    'property-version create',
    'property-version update',
    'edge-hostname replace',
    'admin customer update',
  ]) {
    assert.ok(checked.includes(expected), `${expected} was not checked`);
  }
  assert.equal(checked.length, 16);
});

test('the parent command listing marks example-capable arguments as required', () => {
  const property = run('property', '--help');
  assert.match(property.stdout, /^ {2}update \[options\] <id> /m);

  const versions = run('property-version', '--help');
  assert.match(versions.stdout, /^ {2}create \[options\] <propertyId> /m);
  assert.match(versions.stdout, /^ {2}update \[options\] <propertyId> <version> /m);
});

test('update commands still accept --example without the positional argument', () => {
  const res = run('property', 'update', '--example');
  assert.equal(res.code, 0);
  assert.equal(typeof JSON.parse(res.stdout).name, 'string');
});

test('cert create and update require --san in self-signed mode', () => {
  const create = run('cert', 'create', '--name', 'x', '--self-signed', 'RSA2048', '--common-name', 'x.mwtrial.info');
  assert.equal(create.code, 4);
  assert.equal(create.stderr, '');
  assert.equal(JSON.parse(create.stdout).error.code, 'VALIDATION');
  assert.match(JSON.parse(create.stdout).error.message, /--san/);

  const update = run('cert', 'update', 'cert1', '--self-signed', 'ECC256', '--common-name', 'x.mwtrial.info');
  assert.equal(update.code, 4);
  assert.equal(update.stderr, '');
  assert.equal(JSON.parse(update.stdout).error.code, 'VALIDATION');
  assert.match(JSON.parse(update.stdout).error.message, /--san/);
});

test('unknown top-level command honors an explicit --output format', () => {
  // Explicit -o table when piped: human error on stderr, nothing on stdout.
  const pipedTable = run('-o', 'table', 'bogus');
  assert.equal(pipedTable.code, 1);
  assert.equal(pipedTable.stdout, '');
  assert.match(pipedTable.stderr, /Unknown command: bogus/);

  // Explicit -o json in a terminal: JSON envelope on stdout, nothing on stderr.
  const ttyJson = runWithTty('-o', 'json', 'bogus');
  assert.equal(ttyJson.code, 1);
  assert.equal(ttyJson.stderr, '');
  assert.deepEqual(JSON.parse(ttyJson.stdout), {
    error: {
      code: 'ERROR',
      message: 'Unknown command: bogus. Run `cdnpro --help` to see available commands.',
    },
  });
});
