/**
 * updater.ts — version check, install-scope detection, and update execution.
 *
 * Used by two consumers:
 *   1. `cdnpro update`          — explicit command (commands/update.ts)
 *   2. startup notifier         — passive background check in main.ts
 */

import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import { execSync, spawn } from 'child_process';
import { JsonStore } from './json-store';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type InstallScope = 'global' | 'local' | 'npx';

export interface InstallInfo {
  scope: InstallScope;
  /** Absolute path to the project root (local scope only). */
  projectRoot?: string;
  /** Package manager detected at the project root (local scope only). */
  packageManager?: 'npm' | 'yarn' | 'pnpm';
}

export interface VersionCheckResult {
  current: string;
  latest: string;
  updateAvailable: boolean;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PACKAGE_NAME = 'cdnpro-cli';

// Resolve the current version from the nearest package.json at build time.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CURRENT_VERSION: string = (() => {
  try {
    // __dirname resolves to dist/cli at runtime; walk up to find package.json
    let dir = __dirname;
    for (let i = 0; i < 5; i++) {
      const candidate = path.join(dir, 'package.json');
      if (fs.existsSync(candidate)) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return (require(candidate) as { version?: string }).version ?? '0.0.0';
      }
      dir = path.dirname(dir);
    }
    return '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

export { CURRENT_VERSION };

// Cache: check at most once per 24 hours per install.
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

type NotifierCache = {
  lastCheckTime: number;
  latestKnownVersion: string;
};

let _notifierStore: JsonStore<NotifierCache> | null = null;

/**
 * Built on first use rather than at import, so the cache directory is read
 * from the environment when the first check runs (a test can point it at a
 * temporary directory before then).
 */
function notifierStore(): JsonStore<NotifierCache> {
  _notifierStore ??= new JsonStore<NotifierCache>('update-notifier', {
    lastCheckTime: 0,
    latestKnownVersion: '',
  });
  return _notifierStore;
}

// ---------------------------------------------------------------------------
// Registry fetch
// ---------------------------------------------------------------------------

/** Fetch the latest published version from the npm registry (no external deps). */
export function fetchLatestVersion(): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`;
    const req = https.get(url, { headers: { Accept: 'application/json' } }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`Registry responded with HTTP ${res.statusCode}`));
        res.resume();
        return;
      }
      let body = '';
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body) as { version?: string };
          const version = parsed.version;
          if (!version) {
            reject(new Error('Could not parse version from registry response'));
          } else {
            resolve(version);
          }
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(8000, () => {
      req.destroy(new Error('Registry request timed out'));
    });
  });
}

// ---------------------------------------------------------------------------
// Version comparison (semver — no dependency)
// ---------------------------------------------------------------------------

interface ParsedVersion {
  /** Major, minor and patch as normalised digit strings (no leading zeros). */
  core: [string, string, string];
  /** Dot-separated pre-release identifiers; empty for a release. */
  pre: string[];
}

/** Strip leading zeros from a digit string, keeping a lone "0". */
function normalizeDigits(digits: string): string {
  return digits.replace(/^0+(?=\d)/, '');
}

/**
 * Compare two non-negative integers given as digit strings. Longer means
 * larger once leading zeros are gone; equal lengths compare lexicographically.
 * Going through Number() would round anything above 2^53 and call distinct
 * values equal.
 */
function compareDigits(a: string, b: string): number {
  const left = normalizeDigits(a);
  const right = normalizeDigits(b);
  if (left.length !== right.length) return left.length > right.length ? 1 : -1;
  if (left === right) return 0;
  return left > right ? 1 : -1;
}

/** Parse `1.2.3`, `v1.2.3` or `1.2.3-beta.1`; build metadata is ignored. */
function parseVersion(value: string): ParsedVersion {
  const withoutBuild = value.trim().replace(/^v/i, '').split('+')[0] ?? '';
  const [core = '', ...rest] = withoutBuild.split('-');
  // A missing or non-numeric part counts as 0, as parseInt(n, 10) || 0 did.
  const parts = core.split('.').map((n) => normalizeDigits(/^\d+/.exec(n)?.[0] ?? '0'));
  return {
    core: [parts[0] ?? '0', parts[1] ?? '0', parts[2] ?? '0'],
    pre: rest.length > 0 ? rest.join('-').split('.') : [],
  };
}

/**
 * Returns true when `candidate` is strictly greater than `current`, using
 * semver precedence: a pre-release sorts before its release (`2.0.0-beta.1`
 * < `2.0.0`) and numeric identifiers compare numerically (`beta.2` < `beta.10`),
 * at any magnitude.
 */
export function isNewer(current: string, candidate: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(candidate);

  for (let i = 0; i < 3; i += 1) {
    const order = compareDigits(a.core[i], b.core[i]);
    if (order !== 0) return order < 0;
  }

  // Same version: a release outranks any pre-release of it.
  if (a.pre.length === 0 || b.pre.length === 0) {
    return a.pre.length > 0 && b.pre.length === 0;
  }

  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const left = a.pre[i];
    const right = b.pre[i];
    if (left === undefined) return true; // current has fewer identifiers: it sorts first
    if (right === undefined) return false; // candidate has fewer identifiers: it sorts first
    if (left === right) continue;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const order = compareDigits(left, right);
      if (order === 0) continue; // e.g. "01" and "1"
      return order < 0;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric; // numeric sorts before alphanumeric
    return right > left; // ASCII order
  }
  return false;
}

// ---------------------------------------------------------------------------
// Install-scope detection
// ---------------------------------------------------------------------------

/**
 * Determines how the CLI was installed:
 *   - 'global'  — binary lives under the global npm prefix
 *   - 'local'   — binary lives inside a project's node_modules
 *   - 'npx'     — invoked via npx (no persistent install to update)
 */
export function detectInstallInfo(): InstallInfo {
  // npx sets npm_lifecycle_script or runs from a temp cache directory.
  // The most reliable signal is the presence of npm_execpath combined with
  // the script path containing '_npx' or 'npx-cache'.
  const scriptPath = process.argv[1] ?? '';
  if (scriptPath.includes('_npx') || scriptPath.includes('npx-cache')) {
    return { scope: 'npx' };
  }

  // Attempt to resolve the global npm root and compare against the script path.
  try {
    const globalRoot = execSync('npm root -g', {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();

    if (scriptPath.startsWith(globalRoot)) {
      return { scope: 'global' };
    }
  } catch {
    // npm not on PATH or failed — fall through to local detection
  }

  // Local install: walk upward from cwd to find the nearest package.json
  // that lists this package as a dependency.
  const projectRoot = findProjectRoot(process.cwd());
  if (projectRoot) {
    return {
      scope: 'local',
      projectRoot,
      packageManager: detectPackageManager(projectRoot),
    };
  }

  // Fallback — treat as global
  return { scope: 'global' };
}

/** Walk up the directory tree to find a package.json that depends on PACKAGE_NAME. */
function findProjectRoot(startDir: string): string | null {
  let dir = startDir;
  for (;;) {
    const candidate = path.join(dir, 'package.json');
    if (fs.existsSync(candidate)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        if (
          pkg.dependencies?.[PACKAGE_NAME] !== undefined ||
          pkg.devDependencies?.[PACKAGE_NAME] !== undefined
        ) {
          return dir;
        }
      } catch {
        // malformed package.json — skip
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null; // reached filesystem root
    dir = parent;
  }
}

/** Detect package manager from lock file presence. */
function detectPackageManager(dir: string): 'npm' | 'yarn' | 'pnpm' {
  if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

// ---------------------------------------------------------------------------
// Build the update command for the detected scope / package manager
// ---------------------------------------------------------------------------

export interface UpdateCommand {
  /** The executable to run, e.g. 'npm', 'yarn', 'pnpm'. */
  bin: string;
  /** Arguments to pass. */
  args: string[];
  /** Working directory (only set for local scope). */
  cwd?: string;
  /** Human-readable description of what will run. */
  description: string;
}

export function buildUpdateCommand(info: InstallInfo): UpdateCommand | null {
  switch (info.scope) {
    case 'npx':
      return null; // nothing to update

    case 'global': {
      // For global scope we always use npm — detecting which pm installed it
      // globally is unreliable and risky.
      return {
        bin: 'npm',
        args: ['install', '-g', `${PACKAGE_NAME}@latest`],
        description: `npm install -g ${PACKAGE_NAME}@latest`,
      };
    }

    case 'local': {
      const pm = info.packageManager ?? 'npm';
      switch (pm) {
        case 'yarn':
          return {
            bin: 'yarn',
            args: ['add', `${PACKAGE_NAME}@latest`],
            cwd: info.projectRoot,
            description: `yarn add ${PACKAGE_NAME}@latest  (in ${info.projectRoot})`,
          };
        case 'pnpm':
          return {
            bin: 'pnpm',
            args: ['add', `${PACKAGE_NAME}@latest`],
            cwd: info.projectRoot,
            description: `pnpm add ${PACKAGE_NAME}@latest  (in ${info.projectRoot})`,
          };
        default:
          return {
            bin: 'npm',
            args: ['install', `${PACKAGE_NAME}@latest`],
            cwd: info.projectRoot,
            description: `npm install ${PACKAGE_NAME}@latest  (in ${info.projectRoot})`,
          };
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Run the update
// ---------------------------------------------------------------------------

/** Quote a token for a cmd.exe command line when it contains shell syntax. */
function quoteForCmd(value: string): string {
  return /[\s"&|<>^()]/.test(value) ? `"${value}"` : value;
}

/** Spawn the update command and pipe stdio to the terminal. Returns exit code. */
export function runUpdateCommand(cmd: UpdateCommand): Promise<number> {
  return new Promise((resolve) => {
    // npm/yarn/pnpm are .cmd shims on Windows, which only run through cmd.exe.
    // Spawning cmd.exe directly avoids `shell: true`, which Node deprecates
    // when combined with an args array (DEP0190) and is the shape that emits
    // the warning on every Windows update.
    const child =
      process.platform === 'win32'
        ? spawn(
            process.env.ComSpec ?? 'cmd.exe',
            [
              '/d',
              '/s',
              '/c',
              `"${[cmd.bin, ...cmd.args].map(quoteForCmd).join(' ')}"`,
            ],
            {
              cwd: cmd.cwd,
              stdio: 'inherit',
              windowsVerbatimArguments: true,
            },
          )
        : spawn(cmd.bin, cmd.args, {
            cwd: cmd.cwd,
            stdio: 'inherit',
          });
    child.on('close', (code) => resolve(code ?? 1));
    child.on('error', (err) => {
      process.stderr.write(`Failed to run update command: ${err.message}\n`);
      resolve(1);
    });
  });
}

// ---------------------------------------------------------------------------
// Startup notifier (passive, background)
// ---------------------------------------------------------------------------

/**
 * Check the registry at most once per CHECK_INTERVAL_MS.
 * If a newer version is already known, stash it so `printUpdateNotice` can
 * display it after the main command finishes.
 *
 * The registry request is NOT made in this process. An in-process request
 * (even fire-and-forget) delays process exit: Node waits for any pending
 * getaddrinfo() DNS lookup to finish before the process can exit, so a slow
 * resolver turns every command — even `--version` — into a multi-second wait.
 * Instead, a detached worker (update-check-worker.js) does the fetch and
 * writes the result to the cache; it is picked up on the next run.
 */
let _pendingLatest: string | null = null;

export function scheduleUpdateCheck(): void {
  // Only run in interactive sessions — not in piped / agent mode.
  if (!process.stdout.isTTY) return;

  // The cache is best-effort. A corrupt or unreadable file fails the command
  // otherwise, and rewriting it would silently discard whatever the user or
  // another tool put there, so leave it alone and skip the check this run.
  // JsonStore does not check value types, so a syntactically valid cache with
  // the wrong shape would otherwise reach isNewer and throw there.
  let cached: string;
  let lastCheck: number;
  try {
    const cachedValue: unknown = notifierStore().get('latestKnownVersion');
    const lastCheckValue: unknown = notifierStore().get('lastCheckTime');
    if (
      typeof cachedValue !== 'string' ||
      typeof lastCheckValue !== 'number' ||
      !Number.isFinite(lastCheckValue)
    ) {
      return;
    }
    cached = cachedValue;
    lastCheck = lastCheckValue;
  } catch {
    return;
  }

  // Use whatever the last successful check discovered.
  if (cached && isNewer(CURRENT_VERSION, cached)) {
    _pendingLatest = cached;
  }

  const now = Date.now();
  if (now - lastCheck < CHECK_INTERVAL_MS) return;

  // Stamp *before* the check so an unreachable registry or a missing package
  // is retried at most once per interval, not on every command. When the stamp
  // cannot be written (read-only config directory) skip the check, rather than
  // spawning a worker on every single command.
  try {
    notifierStore().set('lastCheckTime', now);
  } catch {
    return;
  }

  // The worker only exists in the compiled build (not under tsx / ts-node).
  const worker = path.join(__dirname, 'update-check-worker.js');
  if (!fs.existsSync(worker)) return;

  try {
    const child = spawn(process.execPath, [worker], {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => { /* best effort */ });
    child.unref();
  } catch {
    // Could not spawn — silently ignore; never disrupt the command.
  }
}

/** Entry point for the detached worker: fetch the latest version and cache it. */
export async function runUpdateCheckWorker(): Promise<void> {
  try {
    const latest = await fetchLatestVersion();
    notifierStore().set('latestKnownVersion', latest);
  } catch {
    // Network failure / 404 — ignore; lastCheckTime is already stamped.
  }
}

/**
 * Print a one-line upgrade notice to stderr if a newer version was found.
 * Called at the end of a command, whether it succeeded or failed: a version
 * mismatch is often the reason a command failed, so the reminder is most
 * useful there.
 */
export function printUpdateNotice(): void {
  if (!_pendingLatest) return;
  // The notice is for a human watching a terminal. It goes to stderr, so
  // stderr decides: a piped, redirected or agent-captured stream stays clean.
  if (!process.stderr.isTTY) return;
  process.stderr.write(
    `\nNotice: ${PACKAGE_NAME} ${_pendingLatest} is available (you have ${CURRENT_VERSION}). ` +
      `Run \`cdnpro update\` to upgrade.\n`,
  );
}

// ---------------------------------------------------------------------------
// `update --check` result (machine-readable)
// ---------------------------------------------------------------------------

export interface UpdateCheckResult {
  current: string;
  /** Omitted when there is nothing to compare against (an npx run). */
  latest?: string;
  updateAvailable: boolean;
  installScope: InstallScope;
}

/**
 * Build the `update --check` payload. `latest` is undefined for an npx run,
 * which always executes the published version and so has nothing to update.
 */
export function buildUpdateCheck(
  current: string,
  latest: string | undefined,
  installScope: InstallScope,
): UpdateCheckResult {
  const result: UpdateCheckResult = {
    current,
    updateAvailable: latest !== undefined ? isNewer(current, latest) : false,
    installScope,
  };
  if (latest !== undefined) result.latest = latest;
  return result;
}
