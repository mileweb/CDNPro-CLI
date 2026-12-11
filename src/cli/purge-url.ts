import { CliError } from './errors';

export type PurgeUrlKind = 'file' | 'dir' | 'regex';

const MAX_URL_LENGTH = 2048;

/**
 * Client-side checks that mirror the API's purge URL validation
 * (`QuantilUrlValidator`: Apache Commons UrlValidator plus "no bare %"), so a
 * malformed URL fails locally with an actionable message instead of coming
 * back as `400 InvalidPurgeUrl: Special letters need to be encoded`.
 *
 * Returns null when the value is acceptable, or the problem to report.
 */
export function purgeUrlProblem(value: string, kind: PurgeUrlKind): string | null {
  if (value.length > MAX_URL_LENGTH) {
    return `is ${value.length} characters long; the API allows at most ${MAX_URL_LENGTH}`;
  }

  if (!/^https?:\/\//i.test(value)) {
    return 'must begin with http:// or https://';
  }

  // UrlValidator rejects anything outside printable ASCII, and the API cannot
  // guess the intended encoding of a space or a non-ASCII character.
  if (/[^\x21-\x7E]/.test(value)) {
    return 'contains a space or non-ASCII character; percent-encode it (for example a space as %20)';
  }

  // A literal percent must be encoded as %25: the API treats '%' as the start
  // of an escape and rejects the URL otherwise.
  if (/%(?![0-9A-Fa-f]{2})/.test(value)) {
    return 'contains a "%" that is not part of a percent-escape; encode a literal percent as %25';
  }

  if (kind === 'file' && value.includes('*')) {
    return 'must not contain "*"; use --dir for wildcard purges';
  }

  return null;
}

/** Validate one URL and throw a VALIDATION error naming the flag and the problem. */
export function validatePurgeUrl(value: string, kind: PurgeUrlKind, flag: string): void {
  const problem = purgeUrlProblem(value, kind);
  if (problem) {
    throw new CliError(
      'VALIDATION',
      `Invalid ${flag} value "${value}": it ${problem}.`,
      { cliFlag: flag, url: value },
    );
  }
}

/** Validate every URL for one flag; repeatable values are checked individually. */
export function validatePurgeUrls(values: string[] | undefined, kind: PurgeUrlKind, flag: string): void {
  for (const value of values ?? []) validatePurgeUrl(value, kind, flag);
}
