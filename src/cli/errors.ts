import type { CommanderError } from 'commander';
import chalk from 'chalk';
import { sanitizeForTerminal } from './sanitize';
import { printUpdateNotice } from './updater';
import { InvalidArgumentError, ApiError, httpStatusToCode } from '../client/ApiCore';

export { httpStatusToCode };

export const EXIT_CODES = {
  SUCCESS: 0,
  ERROR: 1,
  AUTH_ERROR: 2,
  NOT_FOUND: 3,
  VALIDATION: 4,
  FORBIDDEN: 5,
  RATE_LIMITED: 6,
  SERVER_ERROR: 7,
  TIMEOUT: 8,
  CONFIG_ERROR: 9,
  PRECONDITION_FAILED: 10,
  INCOMPLETE: 11,
  CONFLICT: 12,
} as const;

export type ExitCodeKey = keyof typeof EXIT_CODES;

export class CliError extends Error {
  constructor(
    public readonly code: ExitCodeKey,
    message: string,
    public readonly details?: unknown,
    /** When true, handleError skips printing (output was already emitted). */
    public readonly silent = false,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

interface ApiErrorLike extends Error {
  body?: unknown;
  code?: string;
  ctx?: {
    _res?: { statusCode?: number };
  };
}

function isApiError(err: unknown): err is ApiErrorLike {
  return (
    err instanceof Error &&
    (err as ApiErrorLike).ctx !== undefined &&
    (err as ApiErrorLike).ctx?._res !== undefined
  );
}

/** Map an HTTP status to the exit-code class. Re-exported for tests. */

let currentOutput: string | undefined;

/** Record the parsed global --output value so error formatting can follow it. */
export function setErrorOutput(output: string | undefined): void {
  currentOutput = output;
}

let currentVerbose = 0;

/** Record the parsed global --verbose count for optional debug detail. */
export function setVerbose(level: number | undefined): void {
  currentVerbose = typeof level === 'number' ? level : 0;
}

/** True when the caller passed --verbose (-v) or higher. */
export function isVerbose(): boolean {
  return currentVerbose > 0;
}

/**
 * Human-readable errors when the caller asked for table output, JSON errors
 * for json/jsonl, and the TTY/piped default when no format was specified.
 */
export function outputsHumanErrors(output: string | undefined): boolean {
  if (output === 'table') return true;
  if (output === 'json' || output === 'jsonl') return false;
  return !!process.stdout.isTTY;
}

function printError(payload: {
  code: ExitCodeKey;
  message: string;
  httpStatus?: number;
  body?: unknown;
  details?: unknown;
}): void {
  if (outputsHumanErrors(currentOutput)) {
    process.stderr.write(chalk.red(`Error [${payload.code}]: ${sanitizeForTerminal(payload.message)}\n`));
    if (payload.body) {
      const bodyStr = typeof payload.body === 'string'
        ? payload.body
        : JSON.stringify(payload.body, null, 2);
      process.stderr.write(chalk.dim(sanitizeForTerminal(bodyStr)) + '\n');
    }
  } else {
    process.stdout.write(
      JSON.stringify({
        error: {
          code: payload.code,
          message: payload.message,
          ...(payload.httpStatus !== undefined ? { httpStatus: payload.httpStatus } : {}),
          ...(payload.body !== undefined ? { body: payload.body } : {}),
          ...(payload.details !== undefined ? { details: payload.details } : {}),
        },
      }) + '\n',
    );
  }
}

/**
 * Exit with a mapped code, showing the cached update notice on the way out.
 * The notice otherwise lives in commander's `postAction` hook, which never
 * runs when handleError exits — so a failed command, the one place a version
 * mismatch most often shows up, would never see it.
 */
function exitWithNotice(code: number): never {
  printUpdateNotice();
  process.exit(code);
}

/** A `--wait` polling failure carries the created task ID so callers can resume. */
function taskIdDetails(err: unknown): { taskId: string } | undefined {
  const taskId = (err as { taskId?: unknown } | null | undefined)?.taskId;
  return typeof taskId === 'string' && taskId.length > 0 ? { taskId } : undefined;
}

export function handleError(err: unknown): never {
  if (err instanceof CliError) {
    if (!err.silent) {
      printError({ code: err.code, message: err.message, details: err.details });
    }
    exitWithNotice(EXIT_CODES[err.code]);
  }

  // Bad caller input rejected by the client before any request was made.
  if (err instanceof InvalidArgumentError) {
    printError({ code: 'VALIDATION', message: err.message });
    exitWithNotice(EXIT_CODES.VALIDATION);
  }

  // HTTP error response from the client (structured: code, httpStatus, body).
  if (err instanceof ApiError) {
    printError({
      code: err.code,
      message: err.message,
      httpStatus: err.httpStatus,
      body: err.body,
      details: taskIdDetails(err),
    });
    exitWithNotice(EXIT_CODES[err.code]);
  }

  // Socket-level timeouts (including our own 30s request timeout) have no
  // HTTP status, so map them before the status-based mapping below.
  const errno = (err as { code?: unknown }).code;
  if (errno === 'ETIMEDOUT' || errno === 'ESOCKETTIMEDOUT') {
    printError({
      code: 'TIMEOUT',
      message: err instanceof Error ? err.message : String(err),
      details: taskIdDetails(err),
    });
    exitWithNotice(EXIT_CODES.TIMEOUT);
  }

  if (isApiError(err)) {
    const status = err.ctx?._res?.statusCode;
    const code = httpStatusToCode(status);
    printError({
      code,
      message: err.message,
      httpStatus: status,
      body: (err as ApiErrorLike).body,
      details: taskIdDetails(err),
    });
    exitWithNotice(EXIT_CODES[code]);
  }

  printError({ code: 'ERROR', message: String(err), details: taskIdDetails(err) });
  exitWithNotice(EXIT_CODES.ERROR);
}

/**
 * Best-effort scan of argv for the global --output value. Needed when the
 * option parser itself fails (unknown option, missing argument) before
 * Commander has stored the parsed options.
 */
export function outputOptionFromArgv(args: string[]): string | undefined {
  let value: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '-o' || arg === '--output') {
      if (i + 1 < args.length) value = args[++i];
    } else if (arg.startsWith('--output=')) {
      value = arg.slice('--output='.length);
    } else if (arg.startsWith('-o') && arg.length > 2 && !arg.startsWith('--')) {
      value = arg.startsWith('-o=') ? arg.slice(3) : arg.slice(2);
    }
  }
  return value;
}

/** Map a Commander error code to the CLI's exit-code class. Exported for tests. */
export function commanderErrorToCode(commanderCode: string | undefined): ExitCodeKey {
  switch (commanderCode) {
    case 'commander.unknownOption':
    case 'commander.missingArgument':
    case 'commander.optionMissingArgument':
    case 'commander.invalidArgument':
    case 'commander.excessArguments':
    case 'commander.missingMandatoryOptionValue':
      return 'VALIDATION';
    default:
      // commander.unknownCommand and anything unrecognised.
      return 'ERROR';
  }
}

/** Commander prefixes its error messages with "error: "; the envelope carries the code instead. */
function stripCommanderPrefix(message: string): string {
  return message.replace(/^error:\s*/, '');
}

/** Extract `property` from a help text whose first line is `Usage: cdnpro property [options] [command]`. */
function commandPathFromUsage(stderrText: string | undefined): string {
  const firstLine = (stderrText ?? '').split('\n')[0].trim();
  const match = /^Usage:\s+cdnpro\s+(.*)$/.exec(firstLine);
  if (!match) return '';
  const words: string[] = [];
  for (const token of match[1].split(/\s+/)) {
    if (token.startsWith('[') || token.startsWith('<')) break;
    words.push(token);
  }
  return words.join(' ');
}

export interface CommanderErrorContext {
  /** Text Commander wrote to stderr before throwing (help shown for a command
   *  invoked without its subcommand). */
  stderrText?: string;
  /** The --output value from argv, when it could be read. */
  output?: string;
}

/**
 * Report an error raised by Commander's own argument parsing (unknown option,
 * missing argument, unknown command, missing subcommand) through the same
 * channel as every other CLI error: the JSON error envelope on stdout when
 * stdout is piped / an agent is reading, `Error [CODE]: ...` on stderr in a
 * terminal. Without this, these errors were the one place that still printed
 * plain text to stderr in non-TTY sessions.
 */
export function handleCommanderError(
  err: CommanderError,
  context: CommanderErrorContext = {},
): never {
  // --help, --version and the `help` command already wrote to stdout and asked for exit 0.
  if (err.exitCode === 0) process.exit(0);

  setErrorOutput(context.output);
  const human = outputsHumanErrors(context.output);

  if (err.code === 'commander.help') {
    // A command with subcommands was run without one; Commander wrote that
    // command's help to stderr. Keep it for a human at a terminal; replace it
    // with the error envelope for scripts and agents.
    if (human) {
      if (context.stderrText) process.stderr.write(context.stderrText);
      process.exit(EXIT_CODES.ERROR);
    }
    const path = commandPathFromUsage(context.stderrText);
    const message = path
      ? `Missing subcommand for '${path}'. Run \`cdnpro ${path} --help\` to see available commands.`
      : 'Missing command. Run `cdnpro --help` to see available commands.';
    handleError(new CliError('ERROR', message));
  }

  handleError(new CliError(commanderErrorToCode(err.code), stripCommanderPrefix(err.message)));
}
