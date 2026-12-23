import * as fs from 'fs';
import * as readline from 'readline';
import { CliError, outputsHumanErrors, isVerbose } from './errors';
import { stringifyJson } from './output';
import { OptionMapping, flagForBodyPath } from './option-map';
import { validateBody, ValidationResult } from '../schema/validate';
import { toHttpDate } from '../schema/date-time';

/**
 * Read a JSON body from a file path or stdin ("-").
 * Throws CliError if the path is unreadable or the content is not valid JSON.
 */
export function readBodyFile(filePath: string): unknown {
  let raw: string;
  try {
    raw = filePath === '-'
      ? fs.readFileSync(process.stdin.fd, 'utf8')
      : fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    throw new CliError('ERROR', `Cannot read "${filePath}": ${(e as Error).message}`);
  }

  // Files saved by Notepad or PowerShell 5.1 `Set-Content -Encoding UTF8` start
  // with a UTF-8 BOM, which JSON.parse rejects.
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;

  try {
    return JSON.parse(text);
  } catch (e) {
    throw new CliError('VALIDATION', `"${filePath}" is not valid JSON: ${(e as Error).message}`);
  }
}

/**
 * Formats and emits a validation failure, then throws a CliError (exit code 4).
 *
 * In table/TTY mode: human-readable error lines on stderr.
 * In JSON mode: machine-readable envelope on stdout with the field-level
 *   validation errors and a hint; the full request schema is included only
 *   when --verbose was passed.
 *
 * @param result   - The ValidationResult from validateBody()
 * @param hint     - The full `cdnpro <resource> <operation> --example` command string for the hint message
 * @param output   - The --output flag value (undefined = auto-detect from isTTY)
 * @param mappings - Optional option mappings; used to annotate errors with the CLI flag that
 *                   populates the failing body path (e.g. --hostname)
 */
export function emitValidationError(
  result: ValidationResult,
  hint: string,
  output?: string,
  mappings?: OptionMapping[],
): never {
  const errors = result.errors;
  const isHuman = outputsHumanErrors(output);

  if (isHuman) {
    process.stderr.write('Error: Invalid request body\n');
    for (const e of errors) {
      const flag = flagForBodyPath(e.instancePath || '', mappings);
      process.stderr.write(
        `  - ${e.instancePath || 'body'}: ${e.message}${flag ? ` (flag ${flag})` : ''}\n`,
      );
    }
    process.stderr.write(`\nTip: run \`${hint}\` for a valid template\n`);
  } else {
    const count = errors.length;
    const envelope = {
      error: {
        code: 'VALIDATION',
        message: `Request body failed schema validation (${count} error${count !== 1 ? 's' : ''})`,
        validationErrors: errors.map(e => {
          const cliFlag = flagForBodyPath(e.instancePath || '', mappings);
          return {
            path: e.instancePath || '',
            message: e.message ?? '',
            keyword: e.keyword,
            params: e.params,
            ...(cliFlag ? { cliFlag } : {}),
          };
        }),
        ...(isVerbose() ? { schema: result.schema } : {}),
        hint: `Run \`${hint}\` to see a valid body template; add --verbose to include the request schema`,
      },
    };
    process.stdout.write(stringifyJson(envelope) + '\n');
  }

  throw new CliError('VALIDATION', 'Invalid request body', undefined, true);
}

/**
 * Validate a request body that the CLI is about to send. Skips validation when
 * there is no body (e.g. a report request with no filters).
 *
 * This is the single path used by both `--file` bodies and bodies assembled
 * from individual flags.
 */
export function validateRequestOrThrow(
  openapiPath: string,
  method: string,
  body: unknown,
  hint: string,
  output?: string,
  mappings?: OptionMapping[],
): void {
  if (body === undefined || body === null) return;
  const result = validateBody(openapiPath, method, body);
  if (!result.valid) emitValidationError(result, hint, output, mappings);
}

/**
 * Validates that a required option is present.  Use this instead of
 * Commander's `.requiredOption()` whenever the command also supports
 * `--example`, because `.requiredOption()` rejects the command before
 * the action handler gets a chance to handle `--example`.
 */
export function checkRequiredOption(
  value: string | undefined,
  flagName: string,
): asserts value is string {
  if (!value) {
    throw new CliError('VALIDATION', `Required option ${flagName} not specified`);
  }
}

/**
 * Parse an integer-valued flag. Rejects anything that is not a plain integer:
 * `Number()` alone would accept "1e3", "0x10" and "" (as 0). Exit code 4.
 */
export function parseIntegerOption(value: string, flagName: string): number {
  const text = String(value).trim();
  const parsed = Number(text);
  if (!/^[+-]?\d+$/.test(text) || !Number.isSafeInteger(parsed)) {
    throw new CliError('VALIDATION', `${flagName} must be an integer, got: ${value}`);
  }
  return parsed;
}

export const OUTPUT_FORMATS = ['table', 'json', 'jsonl'] as const;

/**
 * Ask "<question> [y/N]" before a destructive action.
 *
 * - `--confirm` skips the prompt.
 * - When stdout is not a terminal (scripts, agents, piped output) there is
 *   nobody to ask, so the command refuses instead of deleting unprompted;
 *   `--confirm` makes that intent explicit.
 * - Declining, or stdin reaching EOF before an answer, aborts with a non-zero exit
 *   so `cdnpro ... delete x && next-step` never continues after nothing was deleted.
 */
export async function confirmOrAbort(question: string, confirmed?: boolean): Promise<void> {
  if (confirmed === true) return;

  if (!process.stdout.isTTY) {
    throw new CliError(
      'ERROR',
      'Refusing to continue: stdout is not a terminal, so the confirmation prompt cannot be shown. ' +
        'Pass --confirm to proceed non-interactively.',
    );
  }

  const answer = await new Promise<string | null>((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on('close', () => { if (!answered) resolve(null); });
    rl.question(`${question} [y/N] `, (ans) => {
      answered = true;
      rl.close();
      resolve(ans);
    });
  });

  if (answer === null) {
    throw new CliError(
      'ERROR',
      'No confirmation received (stdin closed). Re-run with --confirm to proceed non-interactively.',
    );
  }
  if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
    process.stderr.write('Aborted.\n');
    throw new CliError('ERROR', 'Aborted.', undefined, true);
  }
}

/** Reject unsupported --output values with exit code 4. */
export function validateOutputOption(value: unknown): void {
  if (value === undefined) return;
  if (typeof value === 'string' && (OUTPUT_FORMATS as readonly string[]).includes(value)) return;
  throw new CliError(
    'VALIDATION',
    `Invalid --output value: "${String(value)}". Allowed values: ${OUTPUT_FORMATS.join(', ')}`,
    { cliFlag: '--output', allowedValues: OUTPUT_FORMATS },
  );
}

/**
 * Normalize --if-unmodified-since for the HTTP header. Accepts an HTTP-date
 * (as returned by the API's Last-Modified) or an RFC 3339 date-time, which is
 * converted to the equivalent UTC HTTP-date. Exits 4 on anything else.
 */
export function normalizeIfUnmodifiedSince(value: string): string {
  const normalized = toHttpDate(value);
  if (!normalized) {
    throw new CliError(
      'VALIDATION',
      '--if-unmodified-since must be an HTTP-date ' +
        '(e.g. "Thu, 01 Jan 2026 00:00:00 GMT") or an RFC 3339 date-time ' +
        '(e.g. "2026-01-01T00:00:00Z")',
      { cliFlag: '--if-unmodified-since' },
    );
  }
  return normalized;
}

/**
 * Given a raw API response, extract the resource ID from the Location header
 * and enrich the response body with it.  Many CDN Pro POST endpoints return
 * the new resource's URL in the Location header rather than in the body.
 *
 * Throws when neither the body nor the Location header yields an ID: the
 * resource was created, but printing `"undefined"` (or a JSON envelope with the
 * ID key silently dropped) would hand scripts a result they cannot use.
 */
export function enrichWithLocationId(
  raw: { obj: unknown; ctx: { _res: { headers: Record<string, string | string[] | undefined> } } },
): Record<string, unknown> {
  const data = (raw.obj !== null && typeof raw.obj === 'object' ? raw.obj : {}) as Record<string, unknown>;
  if (data['id'] !== undefined && data['id'] !== null && data['id'] !== '') return data;
  const header = raw.ctx._res.headers['location'];
  const location = Array.isArray(header) ? header[0] : header;
  // Ignore any query string/fragment and trailing slash before taking the last segment.
  const id = location?.split(/[?#]/)[0].replace(/\/+$/, '').split('/').pop();
  if (id) {
    return { ...data, id };
  }
  throw new CliError(
    'ERROR',
    'The request succeeded, but the server returned no resource ID (no "id" in the body and no ' +
      'Location header). The resource may have been created; check it with the matching list command.',
  );
}

