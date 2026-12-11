import { CliError } from './errors';

/**
 * A hostname with optional port: dotted labels of letters, digits and internal
 * hyphens, or an IPv4 address. IPv6 literals are not accepted (the API host is
 * a DNS name).
 */
const HOST_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?::\d{1,5})?$/;

const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;

/**
 * Normalize an API host supplied by a person: strip an http(s) scheme and a
 * trailing slash, then validate that what remains is a bare host[:port].
 *
 * A pasted URL such as `https://ngapi-qa-acc.quantil.com` used to be stored
 * verbatim and then handed to the socket layer, which failed with
 * `getaddrinfo ENOTFOUND https://...`. Normalizing here keeps every caller
 * (profile, --host flag, CDNPRO_HOST) consistent.
 */
export function normalizeHost(input: string): string {
  const value = String(input ?? '').trim();
  if (!value) {
    throw new CliError('CONFIG_ERROR', 'API host is required.');
  }

  const schemeMatch = SCHEME_RE.exec(value);
  if (schemeMatch && !['http', 'https'].includes(schemeMatch[1].toLowerCase())) {
    throw new CliError(
      'CONFIG_ERROR',
      `Invalid API host "${value}": only http:// and https:// are supported.`,
    );
  }

  const withoutScheme = schemeMatch ? value.slice(schemeMatch[0].length) : value;
  const host = withoutScheme.replace(/\/+$/, '');

  if (host.includes('/') || host.includes('?') || host.includes('#')) {
    throw new CliError(
      'CONFIG_ERROR',
      `Invalid API host "${value}": enter only the host name, without a path, query, or fragment ` +
        '(for example ngapi.cdnetworks.com).',
    );
  }

  if (!HOST_RE.test(host)) {
    throw new CliError(
      'CONFIG_ERROR',
      `Invalid API host "${value}": expected a hostname such as ngapi.cdnetworks.com, ` +
        'optionally with a port.',
    );
  }

  // Reject a port the socket layer cannot use here as well, so `auth login`
  // cannot save a profile that every later command would refuse.
  splitHostPort(host);

  return host;
}

export interface HostParts {
  host: string;
  port?: number;
}

/**
 * Split a normalized `host` or `host:port` into the fields ServerInfo takes.
 * ApiCore hands `host` straight to the socket as the DNS name, so a port left
 * on it would be looked up as part of the hostname and fail with ENOTFOUND.
 */
export function splitHostPort(value: string): HostParts {
  const match = /^(.*):(\d{1,5})$/.exec(value);
  if (!match) return { host: value };

  const port = Number(match[2]);
  if (port < 1 || port > 65535) {
    throw new CliError(
      'CONFIG_ERROR',
      `Invalid port ${match[2]} in API host "${value}": ports must be between 1 and 65535.`,
    );
  }
  return { host: match[1], port };
}
