import { execFile } from 'node:child_process';

const hidden = new Set(['.git', 'node_modules', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', 'venv']);

export function defaultHidden(name: string): boolean {
  return hidden.has(name) || name.startsWith('.long-upload-');
}

// Git owns ignore syntax; unavailable Git or non-repositories retain the basic filter.
export function ignoredFiles(directory: string, names: string[]): Promise<Set<string>> {
  if (!names.length) return Promise.resolve(new Set());
  return new Promise(resolve => {
    const child = execFile('git', ['-C', directory, 'check-ignore', '--no-index', '-z', '--stdin'],
      { timeout: 2000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout) => {
        resolve(error && error.code !== 1 ? new Set() : new Set(stdout.split('\0').filter(Boolean)));
      });
    child.stdin?.on('error', () => {});
    child.stdin?.end(names.join('\0') + '\0');
  });
}
