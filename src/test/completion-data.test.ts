import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { Command } from 'commander';
import { registerAllCommands } from '../cli/register-commands';
import {
  flagCompletions,
  renderBashFlagCases,
  renderPowerShellFlagCases,
} from '../cli/completion-data';

function buildRoot(): Command {
  const program = new Command();
  registerAllCommands(program);
  return program;
}

function findCommand(root: Command, path: string): Command | undefined {
  let cmd: Command | undefined = root;
  for (const name of path.split('/')) {
    cmd = cmd?.commands.find((child) => child.name() === name);
    if (!cmd) return undefined;
  }
  return cmd;
}

const root = buildRoot();
const flags = flagCompletions(root);

test('every completion flag is declared by the command it belongs to', () => {
  const problems: string[] = [];
  for (const [path, list] of flags) {
    const cmd = findCommand(root, path);
    if (!cmd) {
      problems.push(`${path}: no such command`);
      continue;
    }
    const declared = new Set(cmd.options.map((option) => option.long));
    for (const flag of list) {
      if (!declared.has(flag)) problems.push(`${path}: ${flag} is not declared`);
    }
    if (list.includes('--help')) problems.push(`${path}: --help should not be offered`);
  }
  assert.deepEqual(problems, []);
});

test('flag lists follow the commands instead of a hand-maintained copy', () => {
  assert.ok(flags.get('log-config/create')?.includes('--example'), 'a flag the old list was missing');
  assert.deepEqual(
    flags.get('log-aggregation-point/list'),
    ['--search'],
    'pagination flags the command never declared',
  );
  assert.ok(flags.get('admin/apicall/list')?.includes('--before'), 'third-level command');
  assert.ok(flags.get('schema')?.includes('--direction'), 'command with positional arguments');
  assert.ok(flags.get('property/delete')?.includes('--confirm'), 'delete confirmation');
});

test('the generated scripts offer every command that has flags', () => {
  const bash = renderBashFlagCases(root);
  const powershell = renderPowerShellFlagCases(root);

  for (const path of flags.keys()) {
    if (path === 'schema') {
      // Flags stay valid after the <resource> positional.
      assert.match(bash, /schema\|schema\/\*/);
      assert.match(powershell, /\$path -like 'schema\*'/);
      continue;
    }
    assert.ok(bash.includes(`${path}) flags="`), `${path} missing from bash completion`);
    assert.ok(powershell.includes(`'${path}'`), `${path} missing from PowerShell completion`);
  }
});

// ── Behaviour of the generated bash script, run through a real bash ──────────

const bash = spawnSync('bash', ['--version'], { encoding: 'utf8' });
const hasBash = !bash.error && bash.status === 0;

function generateBashScript(): string {
  const program = new Command();
  registerAllCommands(program);
  let out = '';
  const original = process.stdout.write;
  process.stdout.write = ((chunk: unknown) => { out += String(chunk); return true; }) as typeof process.stdout.write;
  try {
    program.parse(['node', 'cdnpro', 'completion', 'bash']);
  } finally {
    process.stdout.write = original;
  }
  return out;
}

/** Complete `words` with the cursor on word index `cword`; returns the candidates. */
function complete(script: string, words: string[], cword: number): string[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdnpro-completion-'));
  try {
    const file = path.join(dir, 'cdnpro.bash');
    fs.writeFileSync(file, script);
    const driver = [
      `source '${file.split(path.sep).join('/')}'`,
      `COMP_WORDS=(${words.map((w) => `'${w}'`).join(' ')})`,
      `COMP_CWORD=${cword}`,
      'COMPREPLY=()',
      '_cdnpro',
      'printf "%s\\n" "${COMPREPLY[@]}"',
    ].join('\n');
    const res = spawnSync('bash', ['-c', driver], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.split('\n').filter(Boolean);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('bash: top-level completion includes whoami', { skip: !hasBash }, () => {
  assert.ok(complete(generateBashScript(), ['cdnpro', 'who'], 1).includes('whoami'));
});

test('bash: options typed earlier do not change which command is completed', { skip: !hasBash }, () => {
  const script = generateBashScript();
  assert.deepEqual(complete(script, ['cdnpro', 'update', '--check', '--y'], 3), ['--yes']);
  assert.deepEqual(complete(script, ['cdnpro', 'update', '--y'], 2), ['--yes']);
  assert.ok(complete(script, ['cdnpro', 'property', 'list', '--limit', '5', '--re'], 5).includes('--report-range'));
  assert.deepEqual(complete(script, ['cdnpro', 'admin', 'apicall', 'list', '--be'], 4), ['--before']);
});

test('bash: a status value containing a space is inserted as one word', { skip: !hasBash }, () => {
  const [candidate] = complete(generateBashScript(), ['cdnpro', 'validation', 'list', '--status', 'in'], 4);
  assert.equal(candidate, String.raw`in\ progress`);

  // What the shell will see once readline inserts the candidate verbatim.
  const parsed = spawnSync('bash', ['-c', `set -- ${candidate}; printf '%s' "$#:$1"`], { encoding: 'utf8' });
  assert.equal(parsed.stdout, '1:in progress');
});
