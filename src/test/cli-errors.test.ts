import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { CommanderError } from 'commander';
import {
  commanderErrorToCode,
  outputOptionFromArgv,
  handleCommanderError,
  handleError,
} from '../cli/errors';
import { ApiError } from '../client/ApiCore';
import { printJson, stringifyJson } from '../cli/output';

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

test('Commander usage errors map to VALIDATION; unknown commands to ERROR', () => {
  assert.equal(commanderErrorToCode('commander.unknownOption'), 'VALIDATION');
  assert.equal(commanderErrorToCode('commander.missingArgument'), 'VALIDATION');
  assert.equal(commanderErrorToCode('commander.optionMissingArgument'), 'VALIDATION');
  assert.equal(commanderErrorToCode('commander.invalidArgument'), 'VALIDATION');
  assert.equal(commanderErrorToCode('commander.excessArguments'), 'VALIDATION');
  assert.equal(commanderErrorToCode('commander.unknownCommand'), 'ERROR');
  assert.equal(commanderErrorToCode('commander.somethingNew'), 'ERROR');
  assert.equal(commanderErrorToCode(undefined), 'ERROR');
});

test('--output is found anywhere in argv, including attached and = forms', () => {
  assert.equal(outputOptionFromArgv(['property', 'list', '--bogus', '-o', 'json']), 'json');
  assert.equal(outputOptionFromArgv(['-o', 'jsonl']), 'jsonl');
  assert.equal(outputOptionFromArgv(['--output=json']), 'json');
  assert.equal(outputOptionFromArgv(['-o=json']), 'json');
  assert.equal(outputOptionFromArgv(['-ojson']), 'json');
  assert.equal(outputOptionFromArgv(['property', 'list']), undefined);
  assert.equal(outputOptionFromArgv(['-o', 'table', '-o', 'json']), 'json', 'last one wins');
  assert.equal(outputOptionFromArgv(['--', '-o', 'json']), undefined, 'ignored after --');
});

test('non-TTY: unknown option becomes a JSON VALIDATION envelope on stdout', () => {
  const restore = setTty({ stdout: false, stderr: false });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleCommanderError(
      new CommanderError(1, 'commander.unknownOption', "error: unknown option '--bogus'"),
    ));
  } finally {
    restore();
  }
  assert.equal(res.code, 4);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    error: { code: 'VALIDATION', message: "unknown option '--bogus'" },
  });
});

test('non-TTY: ApiError becomes the standard error envelope with httpStatus and body', () => {
  const restore = setTty({ stdout: false, stderr: false });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleError(new ApiError('Status code is 401, not 200/201/204', {
      httpStatus: 401,
      body: { code: 'Unauthorized' },
    })));
  } finally {
    restore();
  }
  assert.equal(res.code, 2);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    error: {
      code: 'AUTH_ERROR',
      message: 'Status code is 401, not 200/201/204',
      httpStatus: 401,
      body: { code: 'Unauthorized' },
    },
  });
});

test('non-TTY: a polling failure envelope keeps httpStatus/body and adds details.taskId', () => {
  const err = new ApiError('Status code is 503, not 200/201/204', {
    httpStatus: 503,
    body: { code: 'ServiceUnavailable' },
  });
  (err as { taskId?: string }).taskId = 'task-1';
  const restore = setTty({ stdout: false, stderr: false });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleError(err));
  } finally {
    restore();
  }
  assert.equal(res.code, 7);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    error: {
      code: 'SERVER_ERROR',
      message: 'Status code is 503, not 200/201/204',
      httpStatus: 503,
      body: { code: 'ServiceUnavailable' },
      details: { taskId: 'task-1' },
    },
  });
});

test('non-TTY: missing positional argument becomes a JSON VALIDATION envelope', () => {
  const restore = setTty({ stdout: false, stderr: false });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleCommanderError(
      new CommanderError(1, 'commander.missingArgument', "error: missing required argument 'id'"),
    ));
  } finally {
    restore();
  }
  assert.equal(res.code, 4);
  assert.deepEqual(JSON.parse(res.stdout), {
    error: { code: 'VALIDATION', message: "missing required argument 'id'" },
  });
});

test('non-TTY: unknown subcommand keeps exit 1 and keeps the suggestion', () => {
  const restore = setTty({ stdout: false, stderr: false });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleCommanderError(
      new CommanderError(1, 'commander.unknownCommand', "error: unknown command 'bogus'\n(Did you mean logout?)"),
    ));
  } finally {
    restore();
  }
  assert.equal(res.code, 1);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    error: { code: 'ERROR', message: "unknown command 'bogus'\n(Did you mean logout?)" },
  });
});

test('non-TTY: a command run without its subcommand emits the envelope, not help text', () => {
  const helpText = 'Usage: cdnpro property [options] [command]\n\nManage CDN properties\n';
  const restore = setTty({ stdout: false, stderr: false });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleCommanderError(
      new CommanderError(1, 'commander.help', '(outputHelp)'),
      { stderrText: helpText },
    ));
  } finally {
    restore();
  }
  assert.equal(res.code, 1);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    error: {
      code: 'ERROR',
      message: "Missing subcommand for 'property'. Run `cdnpro property --help` to see available commands.",
    },
  });
});

test('TTY: missing subcommand still prints the command help to stderr and exits 1', () => {
  const helpText = 'Usage: cdnpro property [options] [command]\n\nManage CDN properties\n';
  const restore = setTty({ stdout: true, stderr: true });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleCommanderError(
      new CommanderError(1, 'commander.help', '(outputHelp)'),
      { stderrText: helpText },
    ));
  } finally {
    restore();
  }
  assert.equal(res.code, 1);
  assert.equal(res.stdout, '');
  assert.equal(res.stderr, helpText);
});

test('TTY: parse errors stay human-readable on stderr', () => {
  const restore = setTty({ stdout: true, stderr: true });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleCommanderError(
      new CommanderError(1, 'commander.unknownOption', "error: unknown option '--bogus'"),
    ));
  } finally {
    restore();
  }
  assert.equal(res.code, 4);
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /Error \[VALIDATION\]: unknown option '--bogus'/);
});

test('--output decides the error format over TTY detection', () => {
  const restore = setTty({ stdout: true, stderr: true });
  let jsonRes: ReturnType<typeof captureExit>;
  let tableRes: ReturnType<typeof captureExit>;
  try {
    jsonRes = captureExit(() => handleCommanderError(
      new CommanderError(1, 'commander.unknownOption', "error: unknown option '--bogus'"),
      { output: 'json' },
    ));
  } finally {
    restore();
  }
  assert.equal(jsonRes.code, 4);
  assert.deepEqual(JSON.parse(jsonRes.stdout), {
    error: { code: 'VALIDATION', message: "unknown option '--bogus'" },
  });

  const restorePipe = setTty({ stdout: false, stderr: false });
  try {
    tableRes = captureExit(() => handleCommanderError(
      new CommanderError(1, 'commander.unknownOption', "error: unknown option '--bogus'"),
      { output: 'table' },
    ));
  } finally {
    restorePipe();
  }
  assert.equal(tableRes.code, 4);
  assert.equal(tableRes.stdout, '');
  assert.match(tableRes.stderr, /Error \[VALIDATION\]: unknown option '--bogus'/);
});

test('help and version exits pass through with code 0', () => {
  const restore = setTty({ stdout: false, stderr: false });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => handleCommanderError(
      new CommanderError(0, 'commander.helpDisplayed', '(outputHelp)'),
    ));
  } finally {
    restore();
  }
  assert.equal(res.code, 0);
  assert.equal(res.stdout, '');
  assert.equal(res.stderr, '');
});

test('stringifyJson is compact when stdout is not a TTY', () => {
  const restore = setTty({ stdout: false });
  try {
    assert.equal(stringifyJson({ a: 1, b: [1, 2] }), '{"a":1,"b":[1,2]}');
  } finally {
    restore();
  }
});

test('stringifyJson is indented when stdout is a TTY', () => {
  const restore = setTty({ stdout: true });
  try {
    assert.equal(stringifyJson({ a: 1 }), '{\n  "a": 1\n}');
  } finally {
    restore();
  }
});

test('printJson emits one compact line when piped', () => {
  const restore = setTty({ stdout: false });
  let res: ReturnType<typeof captureExit>;
  try {
    res = captureExit(() => printJson([{ id: 'a' }], { total: 1 }));
  } finally {
    restore();
  }
  assert.equal(res.stdout, '{"data":[{"id":"a"}],"meta":{"total":1}}\n');
});
