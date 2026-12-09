import { after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

// Imported only by test files: production locks must never touch the real user's home.
const directory = await mkdtemp(join(tmpdir(), 'long-test-home-'));
const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
const previous = process.env[key];
process.env[key] = directory;
assert.equal(resolve(homedir()), resolve(directory));
after(async () => {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
  await rm(directory, { recursive: true, force: true });
});
