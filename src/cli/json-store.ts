import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The directory conf@9 kept the CLI's files in (env-paths "cdnpro" with the "nodejs" suffix), so
 * profiles saved by earlier versions keep loading:
 * ~/Library/Preferences/cdnpro-nodejs (macOS), $XDG_CONFIG_HOME or ~/.config/cdnpro-nodejs
 * (Linux), %APPDATA%\cdnpro-nodejs\Config (Windows).
 */
export function configDirectory(): string {
  const name = 'cdnpro-nodejs';
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Preferences', name);
  if (process.platform === 'win32') {
    return path.join(process.env['APPDATA'] || path.join(home, 'AppData', 'Roaming'), name, 'Config');
  }
  return path.join(process.env['XDG_CONFIG_HOME'] || path.join(home, '.config'), name);
}

/**
 * A JSON object in `<dir>/<name>.json`, read on every get and replaced on every set.
 *
 * - A missing file or key reads as its default; defaults are not written to the file.
 * - Writes go to a temporary file that is renamed over the old one, keeping its permissions.
 * - A file that is not valid JSON is an error, so a damaged file is never silently replaced.
 */
export class JsonStore<T extends Record<string, unknown>> {
  readonly path: string;

  constructor(name: string, private readonly defaults: T, dir: string = configDirectory()) {
    this.path = path.join(dir, `${name}.json`);
  }

  get<K extends keyof T & string>(key: K): T[K] {
    const data = this.read();
    const value = Object.prototype.hasOwnProperty.call(data, key) ? data[key] : this.defaults[key];
    // Callers mutate the objects they get, which must not change the defaults.
    return value === undefined ? value as T[K] : JSON.parse(JSON.stringify(value)) as T[K];
  }

  set<K extends keyof T & string>(key: K, value: T[K]): void {
    this.write({ ...this.read(), [key]: value });
  }

  private read(): Partial<T> {
    let text: string;
    try {
      text = fs.readFileSync(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw err;
    }
    const data = JSON.parse(text) as unknown;
    return data !== null && typeof data === 'object' && !Array.isArray(data) ? data as Partial<T> : {};
  }

  private write(data: Partial<T>): void {
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    let mode: number | undefined;
    try {
      mode = fs.statSync(this.path).mode & 0o777;
    } catch {
      // No file yet: the new one gets the default permissions.
    }

    const text = JSON.stringify(data, null, '\t');
    const temp = `${this.path}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, text, mode === undefined ? undefined : { mode });
      // writeFileSync applies the umask to the mode.
      if (mode !== undefined) fs.chmodSync(temp, mode);
      fs.renameSync(temp, this.path);
    } catch (err) {
      fs.rmSync(temp, { force: true });
      // Windows can refuse to rename over a file another process has open.
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EXDEV') throw err;
      fs.writeFileSync(this.path, text);
    }
  }
}
