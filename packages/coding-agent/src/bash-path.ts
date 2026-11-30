import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

/** Use one command language on every platform; never silently fall back to CMD. */
export function resolveBash(): string {
  const custom = process.env['LONG_BASH_PATH'];
  const windows = process.platform === 'win32';
  const candidates = custom ? [custom] : [
    ...(windows
      ? [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']]
        .filter((path): path is string => !!path).map(path => join(path, 'Git', 'bin', 'bash.exe'))
      : ['/bin/bash']),
    ...(process.env['PATH'] ?? '').split(delimiter).filter(Boolean)
      .map(path => join(path, windows ? 'bash.exe' : 'bash')),
  ];
  for (const path of candidates) {
    // Legacy WSL launchers use a different filesystem and cwd; require native Bash.
    if (windows && /[\\/](?:System32|Sysnative)[\\/]bash\.exe$/i.test(path)) continue;
    try {
      accessSync(path, windows ? constants.F_OK : constants.X_OK);
      return path;
    } catch { /* Try the next installed Bash. */ }
  }
  throw new Error('Bash not found. Install Git for Windows or Bash, or set LONG_BASH_PATH to a native Bash executable. CMD fallback is disabled.');
}
