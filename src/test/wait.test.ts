import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { waitForTask, parseWaitOptions } from '../cli/wait';
import { CliError } from '../cli/errors';
import { ApiError } from '../client/ApiCore';

/** Silence the NDJSON poll events waitForTask writes to stderr when not on a TTY. */
function muteStderr<T>(fn: () => Promise<T>): Promise<T> {
  const original = process.stderr.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  return fn().finally(() => { process.stderr.write = original; });
}

const running = { status: 'inprogress' };
const succeeded = { status: 'succeeded' };

function httpError(statusCode: number): Error {
  return Object.assign(new Error(`Status code is ${statusCode}`), { ctx: { _res: { statusCode } } });
}

test('parseWaitOptions applies defaults and accepts plain positive integers', () => {
  assert.deepEqual(parseWaitOptions({}, { timeout: 600, pollInterval: 30 }), { timeout: 600, pollInterval: 30 });
  assert.deepEqual(
    parseWaitOptions({ timeout: '90', pollInterval: '5' }, { timeout: 600, pollInterval: 30 }),
    { timeout: 90, pollInterval: 5 },
  );
});

test('parseWaitOptions rejects values parseInt would have let through', () => {
  for (const bad of ['10abc', '1.5', '0', '-1', 'abc', '', ' ']) {
    assert.throws(
      () => parseWaitOptions({ timeout: bad }, { timeout: 600, pollInterval: 30 }),
      (e: unknown) => e instanceof CliError && e.code === 'VALIDATION' && /--timeout/.test(e.message),
      `--timeout ${JSON.stringify(bad)}`,
    );
  }
  assert.throws(
    () => parseWaitOptions({ pollInterval: '0' }, { timeout: 600, pollInterval: 30 }),
    /--poll-interval must be a positive integer/,
  );
});

test('waitForTask reads the prefetch status from metaData', async () => {
  let calls = 0;
  const finished = { metaData: { status: 'finished', successRate: 100 } };
  const task = await muteStderr(() => waitForTask(
    async () => (++calls < 2 ? { metaData: { status: 'inprogress', successRate: 40 } } : finished),
    'p1',
    { taskType: 'prefetch', timeout: 5, pollInterval: 1 },
  ));
  assert.deepEqual(task, finished);
  assert.equal(calls, 2);
});

test('waitForTask does not treat a lowercase metadata key as prefetch status', async () => {
  // The API returns `metaData`; a response without it never reaches a terminal state.
  await assert.rejects(
    muteStderr(() => waitForTask(
      async () => ({ metadata: { status: 'finished' } }),
      'p2',
      { taskType: 'prefetch', timeout: 1, pollInterval: 1 },
    )),
    (e: unknown) => e instanceof CliError && e.code === 'TIMEOUT',
  );
});

test('waitForTask polls once more at the deadline instead of sleeping past it', async () => {
  let calls = 0;
  const started = Date.now();
  const task = await muteStderr(() => waitForTask(
    async () => (++calls < 2 ? running : succeeded),
    't1',
    { taskType: 'deployment', timeout: 1, pollInterval: 30 },
  ));
  assert.deepEqual(task, succeeded);
  assert.equal(calls, 2);
  // The 30s interval is capped at the 1s deadline.
  assert.ok(Date.now() - started < 5000, 'must not sleep a full poll interval');
});

test('waitForTask times out near --timeout, not a whole interval later', async () => {
  const started = Date.now();
  await assert.rejects(
    muteStderr(() => waitForTask(
      async () => running,
      't2',
      { taskType: 'deployment', timeout: 1, pollInterval: 30 },
    )),
    (e: unknown) => e instanceof CliError && e.code === 'TIMEOUT',
  );
  assert.ok(Date.now() - started < 5000);
});

test('waitForTask survives transient polling errors', async () => {
  const sequence: Array<Error | typeof running | typeof succeeded> = [httpError(503), httpError(429), succeeded];
  const task = await muteStderr(() => waitForTask(
    async () => {
      const next = sequence.shift()!;
      if (next instanceof Error) throw next;
      return next;
    },
    't3',
    { taskType: 'deployment', timeout: 30, pollInterval: 0.01 },
  ));
  assert.deepEqual(task, succeeded);
});

test('waitForTask does not retry non-transient errors', async () => {
  let calls = 0;
  await assert.rejects(
    muteStderr(() => waitForTask(
      async () => { calls += 1; throw httpError(404); },
      't4',
      { taskType: 'deployment', timeout: 30, pollInterval: 0.01 },
    )),
    /404/,
  );
  assert.equal(calls, 1);
});

test('waitForTask gives up after repeated transient errors', async () => {
  let calls = 0;
  await assert.rejects(
    muteStderr(() => waitForTask(
      async () => { calls += 1; throw httpError(500); },
      't5',
      { taskType: 'deployment', timeout: 30, pollInterval: 0.01 },
    )),
    /500/,
  );
  assert.equal(calls, 4);
});

test('waitForTask reports a failed task with its details', async () => {
  await assert.rejects(
    muteStderr(() => waitForTask(
      async () => ({ status: 'failed', statusDetails: 'bad cert' }),
      't6',
      { taskType: 'deployment', timeout: 5, pollInterval: 0.01 },
    )),
    /failed: bad cert/,
  );
});

test('a fatal polling error keeps its classification and carries the task ID', async () => {
  const original = new ApiError('Status code is 404, not 200/201/204', {
    httpStatus: 404,
    body: { code: 'NotFound' },
  });
  await assert.rejects(
    muteStderr(() => waitForTask(
      async () => { throw original; },
      't10',
      { taskType: 'deployment', timeout: 30, pollInterval: 0.01 },
    )),
    (e: unknown) => {
      assert.equal(e, original);
      assert.ok(e instanceof ApiError);
      assert.equal(e.code, 'NOT_FOUND');
      assert.equal(e.httpStatus, 404);
      assert.deepEqual(e.body, { code: 'NotFound' });
      assert.equal((e as { taskId?: string }).taskId, 't10');
      return true;
    },
  );
});

test('exhausted transient polling errors carry the task ID', async () => {
  await assert.rejects(
    muteStderr(() => waitForTask(
      async () => { throw httpError(503); },
      't11',
      { taskType: 'deployment', timeout: 30, pollInterval: 0.01 },
    )),
    (e: unknown) => (e as { taskId?: string }).taskId === 't11',
  );
});

test('waitForTask attaches the task ID to a timeout error', async () => {
  await assert.rejects(
    muteStderr(() => waitForTask(
      async () => running,
      't9',
      { taskType: 'deployment', timeout: 1, pollInterval: 30 },
    )),
    (e: unknown) =>
      e instanceof CliError &&
      e.code === 'TIMEOUT' &&
      (e.details as { taskId?: string }).taskId === 't9',
  );
});

test('polling writes progress to stderr and leaves stdout untouched', async () => {
  // Run in a child process: the test runner's own TAP report shares this
  // process's stdout and would be captured along with the polling output.
  const waitModule = path.join(__dirname, '..', 'cli', 'wait.js');
  const script = `
    const { waitForTask } = require(${JSON.stringify(waitModule)});
    let calls = 0;
    waitForTask(
      async () => (++calls < 2 ? { status: 'inprogress' } : { status: 'succeeded' }),
      'p7',
      { taskType: 'deployment', timeout: 5, pollInterval: 0.01 },
    ).then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
  `;
  const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    execFile(process.execPath, ['-e', script], { timeout: 20_000 }, (error, out, err) => {
      if (error) reject(error); else resolve({ stdout: out, stderr: err });
    });
  });

  // `-o json` consumers parse stdout as one document; polling must not land there.
  assert.equal(stdout, '');

  const events = stderr.trim().split('\n').map((line) => JSON.parse(line) as { event: string });
  assert.deepEqual(events.map((e) => e.event), ['poll', 'done']);
});

