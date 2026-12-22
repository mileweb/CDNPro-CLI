import ora from 'ora';
import { CliError } from './errors';
import { sanitizeForTerminal } from './sanitize';
import type { OutputFormat } from './output';

export type TaskType = 'deployment' | 'purge' | 'prefetch' | 'validation';

export interface WaitOptions {
  /** Task type determines how status, progress, and terminal states are interpreted. */
  taskType: TaskType;
  /** Max wait time in seconds. */
  timeout: number;
  /** Poll frequency in seconds. */
  pollInterval: number;
  outputFormat?: OutputFormat;
}

interface TaskPollState {
  status: string;
  progressPercent: number | undefined;
  statusDetails: string | undefined;
}

function extractPollState(taskType: TaskType, task: Record<string, unknown>): TaskPollState {
  switch (taskType) {
    case 'deployment':
      return {
        status: (task['status'] as string | undefined) ?? '',
        progressPercent: undefined,
        statusDetails: (task['statusDetails'] as string | undefined),
      };
    case 'purge':
      return {
        status: (task['status'] as string | undefined) ?? '',
        progressPercent: (task['successRate'] as number | undefined),
        statusDetails: undefined,
      };
    case 'prefetch': {
      // The API returns the status object as `metaData` (confirmed against the
      // live API; the spec now matches).
      const meta = task['metaData'] as Record<string, unknown> | undefined;
      return {
        status: (meta?.['status'] as string | undefined) ?? '',
        progressPercent: (meta?.['successRate'] as number | undefined),
        statusDetails: undefined,
      };
    }
    case 'validation':
      return {
        status: (task['status'] as string | undefined) ?? '',
        progressPercent: undefined,
        statusDetails: (task['statusDetails'] as string | undefined),
      };
  }
}

/**
 * Returns 'success' | 'failure' if the task reached a terminal state, or null if still running.
 */
function resolveTerminal(taskType: TaskType, state: TaskPollState): 'success' | 'failure' | null {
  switch (taskType) {
    case 'deployment':
    case 'validation':
      if (state.status === 'succeeded') return 'success';
      if (state.status === 'failed') return 'failure';
      return null;
    case 'purge':
    case 'prefetch':
      // Purge and prefetch only have one terminal state: 'finished'
      if (state.status === 'finished') return 'success';
      return null;
  }
}

/**
 * Poll a task until it reaches a terminal state or the timeout is exceeded.
 *
 * In interactive TTY mode (table output): shows an ora spinner with live status text.
 * In non-interactive / JSON mode: writes one NDJSON progress line per poll, plus a
 * final "done" line, to **stderr** — stdout carries only the command's result, so
 * `-o json` output stays a single valid document.
 *
 * On failure (deployment / validation), the error message includes {@code statusDetails}
 * from the API response.
 *
 * @param getTask  A function that resolves the current task state given the task ID.
 * @param taskId   The task identifier returned by the create call.
 * @param opts     Task type, timeout, poll interval, and output format.
 * @returns        The final task object when the task succeeds.
 * @throws         CliError('ERROR')   if the task fails.
 * @throws         CliError('TIMEOUT') if the deadline is reached before a terminal state.
 */
export async function waitForTask(
  getTask: (id: string) => Promise<unknown>,
  taskId: string,
  opts: WaitOptions,
): Promise<unknown> {
  const deadline = Date.now() + opts.timeout * 1000;
  const isInteractive =
    process.stdout.isTTY &&
    opts.outputFormat !== 'json' &&
    opts.outputFormat !== 'jsonl';

  // taskId, status and statusDetails all come from the server; keep control
  // characters out of the terminal.
  const label = sanitizeForTerminal(taskId);
  const spinner = isInteractive ? ora(`Waiting for task ${label}…`).start() : null;
  let consecutiveErrors = 0;

  // Always poll at least once, and poll once more at the deadline: sleeping a
  // full interval past it would overshoot --timeout, and skipping the last poll
  // would report a timeout for a task that has just finished.
  for (;;) {
    let task: Record<string, unknown>;
    try {
      task = (await getTask(taskId)) as Record<string, unknown>;
      consecutiveErrors = 0;
    } catch (err) {
      // The task keeps running server-side, so a transient failure (rate limit,
      // 5xx, dropped connection) should not abort the wait.
      consecutiveErrors += 1;
      if (!isTransientPollError(err) || consecutiveErrors > MAX_CONSECUTIVE_POLL_ERRORS) {
        if (spinner) spinner.fail(`Task ${label}: polling failed`);
        throw attachTaskId(err, taskId);
      }
      if (Date.now() >= deadline) break;
      await sleepUntil(opts.pollInterval * 1000, deadline);
      continue;
    }

    const state = extractPollState(opts.taskType, task);
    const resolution = resolveTerminal(opts.taskType, state);

    if (resolution === 'success') {
      if (isInteractive) {
        spinner!.succeed(`Task ${label} completed`);
      } else {
        // Progress goes to stderr so it never mixes with the result on stdout.
        process.stderr.write(
          JSON.stringify({ event: 'done', taskId, data: task }) + '\n',
        );
      }
      return task;
    }

    if (resolution === 'failure') {
      const reason = state.statusDetails ?? 'unknown reason';
      if (isInteractive) {
        spinner!.fail(`Task ${label} failed: ${sanitizeForTerminal(reason)}`);
      }
      throw new CliError('ERROR', `Task ${taskId} failed: ${reason}`, task);
    }

    // Non-terminal state — update spinner or emit poll event
    const progressText =
      state.progressPercent != null ? ` ${state.progressPercent}%` : '';
    if (isInteractive) {
      spinner!.text = `Task ${label}: ${sanitizeForTerminal(state.status)}${progressText}`;
    } else {
      process.stderr.write(
        JSON.stringify({
          event: 'poll',
          taskId,
          status: state.status,
          progressPercent: state.progressPercent,
        }) + '\n',
      );
    }

    if (Date.now() >= deadline) break;
    await sleepUntil(opts.pollInterval * 1000, deadline);
  }

  if (spinner) spinner.fail(`Task ${label} timed out after ${opts.timeout}s`);
  // Keep the task ID machine-readable: the create call succeeded and the task
  // keeps running server-side, so a caller can poll it later.
  throw new CliError(
    'TIMEOUT',
    `Task ${taskId} did not complete within ${opts.timeout}s`,
    { taskId },
  );
}

/** Give up after this many polling failures in a row. */
const MAX_CONSECUTIVE_POLL_ERRORS = 3;

/**
 * Record the task ID on a fatal polling error without changing its class,
 * classification, HTTP status, or body. The create call already succeeded, so
 * a caller that sees the failure needs the ID to resume polling instead of
 * risking a duplicate create.
 */
function attachTaskId(err: unknown, taskId: string): unknown {
  if (err !== null && (typeof err === 'object' || typeof err === 'function')) {
    try {
      const target = err as { taskId?: string };
      if (target.taskId === undefined) target.taskId = taskId;
      return err;
    } catch {
      // Frozen or non-extensible error: copy its prototype and own properties
      // so instanceof and the structured fields survive, then add the ID.
      try {
        const clone = Object.create(
          Object.getPrototypeOf(err),
          Object.getOwnPropertyDescriptors(err),
        ) as { taskId?: string };
        clone.taskId = taskId;
        return clone;
      } catch {
        // Fall through to a plain wrapper.
      }
    }
  }
  return new CliError('ERROR', err instanceof Error ? err.message : String(err), { taskId });
}

/** Rate limiting, server errors, timeouts, and dropped connections are worth retrying. */
function isTransientPollError(err: unknown): boolean {
  const e = err as { code?: unknown; ctx?: { _res?: { statusCode?: number } } };
  const status = e.ctx?._res?.statusCode;
  if (typeof status === 'number') return status === 429 || status >= 500;
  return (
    e.code === 'ETIMEDOUT' ||
    e.code === 'ECONNRESET' ||
    e.code === 'EPIPE' ||
    e.code === 'ECONNREFUSED' ||
    e.code === 'EAI_AGAIN'
  );
}

/** Sleep for `ms`, but never beyond the absolute `deadline` (epoch ms). */
function sleepUntil(ms: number, deadline: number): Promise<void> {
  const delay = Math.max(0, Math.min(ms, deadline - Date.now()));
  return new Promise<void>((resolve) => setTimeout(resolve, delay));
}

export interface WaitFlagValues {
  timeout?: string;
  pollInterval?: string;
}

/**
 * Parse and validate --timeout / --poll-interval. Call this BEFORE sending the
 * create request: a bad value must not be discovered after the task exists.
 * Values must be plain positive integers (so "10abc" and "1.5" are rejected).
 */
export function parseWaitOptions(
  flags: WaitFlagValues,
  defaults: { timeout: number; pollInterval: number },
): { timeout: number; pollInterval: number } {
  const parse = (value: string | undefined, fallback: number, flag: string): number => {
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!/^\d+$/.test(String(value).trim()) || !Number.isSafeInteger(parsed) || parsed < 1) {
      throw new CliError('VALIDATION', `${flag} must be a positive integer, got: ${value}`, { cliFlag: flag });
    }
    return parsed;
  };
  return {
    timeout: parse(flags.timeout, defaults.timeout, '--timeout'),
    pollInterval: parse(flags.pollInterval, defaults.pollInterval, '--poll-interval'),
  };
}

