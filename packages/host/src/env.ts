import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

export interface LoadEnvOptions {
  /** Base directory for a relative path. Defaults to `process.cwd()`. */
  baseDir?: string;
  /** Overwrite variables that already exist. Defaults to `false`. */
  override?: boolean;
}

/**
 * Load a `.env` file into `process.env` (zero dependency).
 *
 * Format: `KEY=VALUE` per line, `#` comments, optional single/double quotes and
 * an optional `export ` prefix. Existing environment variables win unless
 * `override: true`, so a shell variable can always shadow the file.
 *
 * Returns the parsed pairs; a missing file is not an error (returns `{}`).
 */
export function loadEnvFile(filePath = '.env', options: LoadEnvOptions = {}): Record<string, string> {
  const path = isAbsolute(filePath) ? filePath : resolve(options.baseDir ?? process.cwd(), filePath);

  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    return {};
  }

  const loaded: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();

    const separator = line.indexOf('=');
    if (separator <= 0) continue;

    const key = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = line.slice(separator + 1).trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
    if (quoted && value.length >= 2) {
      value = value.slice(1, -1);
    } else {
      // Strip an inline comment, but keep `#` that is part of the value.
      const comment = value.indexOf(' #');
      if (comment !== -1) value = value.slice(0, comment).trim();
    }

    loaded[key] = value;
    if (options.override === true || process.env[key] === undefined) {
      process.env[key] = value;
    }
  }

  return loaded;
}
