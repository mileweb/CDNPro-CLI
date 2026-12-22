import * as https from 'https';
import * as http from 'http';
import * as zlib from 'zlib';
import * as crypto from 'crypto';
import { formatForLog } from './redact';

export interface ServerInfo {
  host: string;
  user: string;
  secretKey: string;
  family?: 4 | 6;
  scheme?: 'http' | 'https';
  /** Override the default port for the scheme (mainly for tests and proxies). */
  port?: number;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | string[]>;
  body?: unknown;
  headers?: Record<string, string>;
  onBehalfOf?: string | number;
  reportRange?: string;
  noCache?: boolean;
  includeChildren?: boolean;
  abortOnError?: boolean;
  verbose?: number;
  debug?: unknown;
  raw?: boolean;
  newConnection?: boolean;
  /** Override the Date string used for auth + body encryption (e.g. cert upload). */
  dateOverride?: string;
}

export interface ResponseContext {
  options: Record<string, unknown>;
  times: {
    start: number;
    socket?: number;
    dns?: number;
    connect?: number;
    tls?: number;
    header?: number;
    finish?: number;
  };
  bodyBytes: { raw: number; decoded: number };
  remoteAddress?: string;
  _res: http.IncomingMessage;
}

export interface RawResponse<T = unknown> {
  obj: T;
  ctx: ResponseContext;
}

/** Error classes shared with the CLI's exit codes. */
export type ApiErrorCode =
  | 'ERROR'
  | 'AUTH_ERROR'
  | 'NOT_FOUND'
  | 'VALIDATION'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'TIMEOUT'
  | 'CONFIG_ERROR'
  | 'PRECONDITION_FAILED'
  | 'INCOMPLETE'
  | 'CONFLICT';

/** Map an HTTP status to an error class. */
export function httpStatusToCode(status: number | undefined): ApiErrorCode {
  switch (true) {
    case status === 400: return 'VALIDATION';
    case status === 401: return 'AUTH_ERROR';
    case status === 403: return 'FORBIDDEN';
    case status === 404: return 'NOT_FOUND';
    case status === 409: return 'CONFLICT';
    case status === 412: return 'PRECONDITION_FAILED';
    case status === 429: return 'RATE_LIMITED';
    case (status ?? 0) >= 500: return 'SERVER_ERROR';
    default: return 'ERROR';
  }
}

/**
 * An HTTP response the API rejected (status outside 2xx). Carries the same
 * classification as the CLI error envelope so library callers can branch on
 * `code` or `httpStatus` instead of parsing the message.
 */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly httpStatus: number | undefined;
  readonly body?: unknown;
  ctx?: ResponseContext;

  constructor(
    message: string,
    opts: { httpStatus?: number; body?: unknown; ctx?: ResponseContext } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.httpStatus = opts.httpStatus;
    this.code = httpStatusToCode(opts.httpStatus);
    this.body = opts.body;
    this.ctx = opts.ctx;
  }
}

/** Plain Error with the extra fields attached to socket/stream failures. */
interface ApiErrorLike extends Error {
  body?: unknown;
  code?: string;
  ctx?: ResponseContext;
}

/** A caller-supplied value the client refuses to put in a request (checked before any I/O). */
export class InvalidArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidArgumentError';
  }
}

/**
 * Encode a caller-supplied value for use as ONE path segment. encodeURIComponent
 * neutralises '/', '?', '#' and '%', but leaves '.' alone, so '..' would still
 * climb a directory ("/cdn/certificates/../versions/1"). Empty values and the
 * dot segments are rejected outright.
 */
export function pathSegment(value: string | number, name = 'id'): string {
  if (value === undefined || value === null || value === '') throw new InvalidArgumentError(`${name} is required`);
  const text = String(value);
  if (text === '.' || text === '..') throw new InvalidArgumentError(`${name} must not be "." or ".."`);
  return encodeURIComponent(text);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Verbose diagnostics are written to stderr so they never corrupt piped data
 * output, and payloads are redacted so credentials do not reach logs.
 */
function verboseLog(message: string): void {
  process.stderr.write(message + '\n');
}

function encodeQuery(query: Record<string, string | number | boolean | string[]>): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      parts.push(`${encodeURIComponent(key)}=${value.map((x) => encodeURIComponent(String(x))).join(',')}`);
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

function withQuery(path: string, query?: Record<string, string | number | boolean | string[]>): string {
  if (!query || Object.keys(query).length === 0) return path;
  const qs = encodeQuery(query);
  if (!qs) return path;
  if (path.includes('?')) return `${path}&${qs.slice(1)}`;
  return `${path}${qs}`;
}

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);

/** Default inactivity timeout for a request, in milliseconds. */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Per-request inactivity timeout. Override with CDNPRO_REQUEST_TIMEOUT_MS for
 * slow report queries or unusually fast-failing networks; invalid values fall
 * back to the default rather than disabling the timeout.
 */
function requestTimeoutMs(): number {
  const raw = process.env['CDNPRO_REQUEST_TIMEOUT_MS'];
  if (raw === undefined || raw.trim() === '') return DEFAULT_REQUEST_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_REQUEST_TIMEOUT_MS;
  // setTimeout(0) disables the timeout, so never round down to it. Node's
  // timers also wrap above 2^31-1 ms.
  return Math.min(2_147_483_647, Math.max(1, Math.floor(value)));
}

/** Render milliseconds as "30s", "12.2s", or "300ms" for error messages. */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 100) / 10;
  return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`;
}

/** Methods whose requests the server requires to be framed with Content-Length. */
const FRAMED_METHODS = new Set(['POST', 'PUT', 'PATCH']);

interface AgentPool {
  http: http.Agent;
  https: https.Agent;
}

interface BuildAuthResult {
  hostname: string;
  method: string;
  headers: Record<string, string>;
  timeout: number;
  abortOnError: boolean;
  verbose: number;
  family?: number;
  path?: string;
  scheme?: string;
  port?: number;
  agent?: http.Agent | https.Agent;
  reqBody?: string | Buffer;
  ctx?: Partial<ResponseContext>;
}

export class ApiCore {
  serverInfo: ServerInfo;
  defaults: RequestOptions;
  private _agents: AgentPool | null = null;

  constructor(serverInfo: ServerInfo, defaults: RequestOptions = {}) {
    if (!serverInfo) throw new Error('serverInfo is required');
    this.serverInfo = serverInfo;
    this.defaults = defaults || {};
    this._ensureAgents();
  }

  private _ensureAgents(): void {
    if (this._agents) return;
    const base = {
      keepAlive: true,
      keepAliveMsecs: 30_000,
      maxSockets: 256,
      maxFreeSockets: 64,
      ...(this.serverInfo.family ? { family: this.serverInfo.family } : {}),
    };

    const httpAgent = new http.Agent(base);
    const httpsAgent = new https.Agent(base);

    // Proactively remove sockets from the free pool when the server
    // closes an idle keep-alive connection (avoids "socket hang up").
    //
    // 'free' fires every time a keep-alive socket is returned to the pool, so
    // registering the handler unconditionally added one listener per reuse and
    // tripped MaxListenersExceededWarning after ten responses on one socket
    // (notably `--all` pagination). Mark the socket so it is registered once.
    const CLEANUP_FLAG = Symbol.for('cdnpro.freeSocketCleanup');
    const cleanupFreeSockets = (agent: http.Agent) => {
      agent.on('free', (socket) => {
        const marked = socket as unknown as Record<symbol, boolean>;
        if (marked[CLEANUP_FLAG] === true) return;
        marked[CLEANUP_FLAG] = true;
        socket.once('close', () => {
          // Server closed idle socket → destroy it so the
          // agent removes it from the free pool.
          socket.destroy();
        });
      });
    };
    cleanupFreeSockets(httpAgent);
    cleanupFreeSockets(httpsAgent);

    this._agents = { http: httpAgent, https: httpsAgent };
  }

  private _resetAgents(): void {
    if (this._agents) {
      try { this._agents.http.destroy(); } catch (_) { /* ignore */ }
      try { this._agents.https.destroy(); } catch (_) { /* ignore */ }
    }
    this._agents = null;
    this._ensureAgents();
  }

  private _buildAuth(options: RequestOptions): BuildAuthResult {
    const serverInfo = this.serverInfo;
    if (!serverInfo?.host || !serverInfo.user || !serverInfo.secretKey) {
      throw new Error('serverInfo must include {host, user, secretKey}');
    }

    const now = new Date();
    const dateStr = options.dateOverride ?? now.toUTCString();
    const hmac = crypto.createHmac('sha1', serverInfo.secretKey);
    hmac.update(dateStr);
    const b64passwd = hmac.digest('base64');
    const authData = Buffer.from(`${serverInfo.user}:${b64passwd}`).toString('base64');

    const out: BuildAuthResult = {
      hostname: serverInfo.host,
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${authData}`,
        Date: dateStr,
        'Accept-Encoding': 'gzip',
        'User-Agent': 'CDNPro-CLI-js/2.0',
      },
      timeout: 10000,
      abortOnError: true,
      verbose: 0,
    };

    if (serverInfo.family) out.family = serverInfo.family;
    if (serverInfo.scheme) out.scheme = serverInfo.scheme;
    if (serverInfo.port) out.port = serverInfo.port;

    if (options) {
      if (options.noCache === true) out.headers['Cache-Control'] = 'no-cache';
      if (options.includeChildren === true) out.headers['Report-Range'] = 'self+children';
      if (options.reportRange) out.headers['Report-Range'] = options.reportRange;
      if (options.onBehalfOf != null) out.headers['On-Behalf-Of'] = String(options.onBehalfOf);
      if (options.debug != null) out.headers['x-debug'] = String(options.debug);
      if (options.abortOnError != null) out.abortOnError = options.abortOnError;
      if (options.verbose != null) out.verbose = options.verbose;
    }

    return out;
  }

  private async _callServer(options: BuildAuthResult): Promise<RawResponse> {
    const stime = Date.now();
    const body = options.reqBody;
    if (!options.headers) options.headers = {};
    if (body !== undefined && body !== null) {
      options.headers['Content-Length'] = `${Buffer.byteLength(body)}`;
    }

    const ctx: Partial<ResponseContext> = options.ctx || {};
    ctx.options = options as unknown as Record<string, unknown>;
    ctx.times = { start: stime };

    const schemeStr = options.scheme === 'http' ? 'http' : 'https';
    const scheme = schemeStr === 'http' ? http : https;

    this._ensureAgents();
    options.agent = schemeStr === 'http' ? this._agents!.http : this._agents!.https;

    if (options.verbose > 1) {
      const portPart = options.port ? `:${options.port}` : '';
      verboseLog(`${options.method} ${schemeStr}://${options.hostname}${portPart}${options.path}`);
      verboseLog(formatForLog(options.headers));
      if (body) verboseLog(formatForLog(body) + '\n');
    }

    const doRequest = (): Promise<RawResponse> => new Promise((resolve, reject) => {
      const request = scheme.request(options as https.RequestOptions, (res) => {
        const hdrTime = Date.now();
        ctx._res = res;
        ctx.times!.header = hdrTime;
        ctx.remoteAddress = res.socket?.remoteAddress;
        if (schemeStr === 'https') {
          (res.socket as unknown as Record<string, unknown>).peerCertificate =
            (res.socket as unknown as tls.TLSSocket).getPeerCertificate?.();
        }

        // A peer that drops the connection after the headers but before the body
        // is complete (proxy idle timeout, load-balancer reset) emits
        // 'aborted'/'close' — not 'error' — and the 30s socket timeout no longer
        // applies once the socket is gone. Without these handlers the promise
        // never settles and the CLI hangs forever.
        let settled = false;
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          fn();
        };
        const failResponse = (err: ApiErrorLike) => settle(() => {
          err.ctx = ctx as ResponseContext;
          reject(err);
        });
        const abortedError = (): ApiErrorLike => {
          const err: ApiErrorLike = new Error(
            `Connection closed before the response completed (${options.method} ` +
              `${options.hostname}${options.path ?? ''})`,
          );
          // Same code as a reset socket, so the idempotent-method retry above applies.
          err.code = 'ECONNRESET';
          return err;
        };

        res.on('aborted', () => failResponse(abortedError()));
        res.on('error', (err: Error) => failResponse(err as ApiErrorLike));
        res.on('close', () => {
          if (!res.complete) failResponse(abortedError());
        });

        const statusOk =
          typeof res.statusCode === 'number' &&
          res.statusCode >= 200 &&
          res.statusCode < 300;

        let uncomp: zlib.Gunzip | zlib.BrotliDecompress | null = null;
        const ce = res.headers['content-encoding'];
        if (ce === 'br') uncomp = zlib.createBrotliDecompress();
        else if (ce === 'gzip') uncomp = zlib.createGunzip();

        // Collect raw bytes and decode once at the end: converting each chunk to a
        // string separately corrupts multi-byte UTF-8 characters split across chunks.
        const chunks: Buffer[] = [];
        let len = 0;
        let data = '';

        const finalProc = () => {
          const resTime = Date.now();
          const decoded = Buffer.concat(chunks);
          data = decoded.toString('utf8');
          ctx.times!.finish = resTime;
          ctx.bodyBytes = { raw: len, decoded: decoded.length };

          if (options.verbose > 0) {
            const headerSec = (hdrTime - stime) / 1000;
            const totalSec = (resTime - stime) / 1000;
            verboseLog(
              `hdrTime ${headerSec}s, total ${totalSec}s, got status ${res.statusCode} w/ ${len} => ${data.length} bytes from ${options.method} ${options.hostname}${options.path}`,
            );
            if (options.verbose > 1 && statusOk === false) {
              verboseLog(formatForLog(data));
            }
          }

          let obj: unknown = data;
          const ct = res.headers['content-type'] || '';
          if (ct.includes('application/json')) {
            try {
              obj = data.length ? JSON.parse(data) : null;
            } catch (_) {
              obj = data;
            }
          }

          if (statusOk || options.abortOnError !== true) {
            settle(() => resolve({ obj, ctx: ctx as ResponseContext }));
            return;
          }

          const err = new ApiError(`Status code is ${res.statusCode}, not 200/201/204`, {
            httpStatus: res.statusCode,
            body: obj,
            ctx: ctx as ResponseContext,
          });
          settle(() => reject(err));
        };

        res.on('data', (chunk: Buffer) => {
          len += chunk.length;
          if (uncomp) uncomp.write(chunk);
          else chunks.push(chunk);
        });

        res.on('end', () => {
          if (uncomp) uncomp.end();
          else finalProc();
        });

        if (uncomp) {
          uncomp.on('data', (chunk: Buffer) => { chunks.push(chunk); });
          uncomp.on('end', finalProc);
          uncomp.on('error', (err: Error) => failResponse(err as ApiErrorLike));
        }
      });

      request.on('error', (err: ApiErrorLike) => {
        err.ctx = ctx as ResponseContext;
        reject(err);
      });

      request.on('socket', (socket) => {
        ctx.times!.socket = Date.now();

        const flag = '__cdnproTimingListenersAttached';
        const s = socket as unknown as Record<string, unknown>;
        if (socket && s[flag] !== true) {
          s[flag] = true;
          socket.once('lookup', () => { ctx.times!.dns = Date.now(); });
          socket.once('connect', () => { ctx.times!.connect = Date.now(); });
          if (schemeStr === 'https') {
            socket.once('secureConnect', () => { ctx.times!.tls = Date.now(); });
          }
        }
      });

      const timeoutMs = requestTimeoutMs();
      request.setTimeout(timeoutMs, () => {
        // Report the value actually configured and how long the request had
        // been running: a message hard-coding 30s misled QA when the wait was
        // shorter (an OS-level connect timeout fires first on some networks).
        const elapsedMs = Date.now() - stime;
        const err: ApiErrorLike = new Error(
          `Request timed out after ${formatDuration(elapsedMs)} ` +
            `(configured request timeout: ${formatDuration(timeoutMs)}; ` +
            `override with CDNPRO_REQUEST_TIMEOUT_MS)`,
        );
        err.code = 'ETIMEDOUT';
        err.ctx = ctx as ResponseContext;
        reject(err);
        request.destroy();
      });

      if (body !== undefined && body !== null) request.write(body);
      request.end();
    });

    try {
      return await doRequest();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Only replay requests that are safe to repeat. A reset after the server
      // accepted a POST/PATCH may mean it was already processed; retrying could
      // create a second deployment, purge, or certificate.
      if ((code === 'ECONNRESET' || code === 'EPIPE') && IDEMPOTENT_METHODS.has(options.method.toUpperCase())) {
        if (options.verbose > 0) {
          verboseLog(`Socket error (${code}), retrying with fresh connection…`);
        }
        this._resetAgents();
        options.agent = (options.scheme === 'http' ? this._agents!.http : this._agents!.https);
        return await doRequest();
      }
      throw err;
    }
  }

  async request(method: string, path: string, req: RequestOptions = {}): Promise<unknown> {
    const merged: RequestOptions & { newConnection?: boolean } = { ...this.defaults, ...(req || {}) };

    if (merged.newConnection === true) {
      this._resetAgents();
    }

    const options = this._buildAuth({
      noCache: merged.noCache,
      includeChildren: merged.includeChildren,
      reportRange: merged.reportRange,
      onBehalfOf: merged.onBehalfOf,
      abortOnError: merged.abortOnError,
      verbose: merged.verbose,
      debug: merged.debug,
      dateOverride: merged.dateOverride,
    });

    options.method = method;
    options.path = withQuery(path, merged.query);

    // The CDN Pro gateway answers 411 when a POST/PUT/PATCH has no body: it
    // rejects both a missing body and Content-Length: 0. Body-less writes (e.g.
    // report endpoints whose filter body is optional) therefore send "{}", and
    // so do values that would frame an empty request ("", a zero-length Buffer).
    // `null` counts as missing too: every operation in the pinned spec declares a
    // requestBody and none allows JSON null, so there is no payload it could mean.
    const bodyIsEmpty =
      merged.body === undefined ||
      merged.body === null ||
      merged.body === '' ||
      (Buffer.isBuffer(merged.body) && merged.body.length === 0);
    if (bodyIsEmpty && FRAMED_METHODS.has(method.toUpperCase())) {
      merged.body = {};
    }

    if (merged.headers) {
      options.headers = { ...options.headers, ...merged.headers };
    }

    if (merged.body !== undefined && merged.body !== null) {
      if (!options.headers['Content-Type']) {
        options.headers['Content-Type'] = 'application/json; charset=UTF-8';
      }
      if (Buffer.isBuffer(merged.body) || typeof merged.body === 'string') {
        options.reqBody = merged.body as string | Buffer;
      } else if (isPlainObject(merged.body) || Array.isArray(merged.body)) {
        options.reqBody = JSON.stringify(merged.body);
      } else {
        options.reqBody = String(merged.body);
      }
    }

    const rsp = await this._callServer(options);
    return merged.raw ? rsp : rsp.obj;
  }
}

// Needed for the TLSSocket cast above
import type * as tls from 'tls';

export { encodeQuery, withQuery };
