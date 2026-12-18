import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('CLI loads .env locale before help, with shell environment taking precedence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'long-cli-locale-'));
  try {
    writeFileSync(join(dir, '.env'), 'LONG_LOCALE=en\n');
    const env: NodeJS.ProcessEnv = { ...process.env, LANG: 'zh_CN.UTF-8' };
    delete env['LONG_LOCALE']; delete env['LC_ALL'];
    const cli = new URL('../apps/cli/src/cli.ts', import.meta.url);
    // -e has no script argv entry; normalize argv before importing the CLI.
    const execute = (extra = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', `process.argv = [process.execPath, 'cli.ts', '--help']; await import(${JSON.stringify(cli.href)});`], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });
    const english = execute();
    assert.equal(english.status, 0, english.stderr);
    assert.match(english.stdout, /Usage:/);
    const chinese = execute({ LONG_LOCALE: 'zh-CN' });
    assert.equal(chinese.status, 0, chinese.stderr);
    assert.match(chinese.stdout, /用法/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
