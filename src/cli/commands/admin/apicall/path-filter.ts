import { win32 } from 'node:path';

/**
 * Convert an argument that Git Bash / MSYS2 rewrote into a Windows path back
 * to the POSIX path the user typed.
 *
 * MSYS path conversion rewrites any argument that looks like an absolute POSIX
 * path: `/cdn/report/` becomes `<MSYS root>/cdn/report/` (for example
 * `C:/Program Files/Git/cdn/report/`) before the CLI sees it. When the value
 * is under the MSYS root reported by the environment, strip the root and
 * restore the leading `/`. Values outside that root are returned unchanged.
 */
export function unmangleMsysPath(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const root = detectMsysRoot(env);
  if (!root) return value;

  const normalized = value.replace(/\\/g, '/');
  const lowerValue = normalized.toLowerCase();
  const lowerRoot = root.toLowerCase();

  if (lowerValue === lowerRoot) return '/';
  if (lowerValue.startsWith(`${lowerRoot}/`)) {
    return normalized.slice(root.length);
  }
  return value;
}

function detectMsysRoot(env: NodeJS.ProcessEnv): string | undefined {
  if (!env.MSYSTEM) return undefined;

  const candidates: string[] = [];
  // Under native Node, MSYS converts MINGW_PREFIX to a Windows path such as
  // C:/Program Files/Git/mingw64; its parent is the MSYS root.
  if (env.MINGW_PREFIX) {
    candidates.push(win32.dirname(env.MINGW_PREFIX));
  }
  // EXEPATH is <root>/bin in Git Bash and <root>/usr/bin in MSYS2.
  if (env.EXEPATH) {
    const binDir = win32.dirname(env.EXEPATH);
    candidates.push(
      win32.basename(binDir).toLowerCase() === 'usr' ? win32.dirname(binDir) : binDir,
    );
  }

  for (const candidate of candidates) {
    if (candidate && candidate !== '.' && candidate !== '/' && candidate !== '\\') {
      return candidate.replace(/\\/g, '/');
    }
  }
  return undefined;
}
