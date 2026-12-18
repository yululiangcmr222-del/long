import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveUpload } from '../packages/host/src/file-upload.ts';

test('uploads preserve bytes and never overwrite same-name files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'long-upload-test-'));
  try {
    const first = await saveUpload(root, 'report.csv', 'YWJj');
    const second = await saveUpload(root, 'report.csv', 'ZGVm');
    assert.notEqual(first, second);
    assert.equal(await readFile(first, 'utf8'), 'abc');
    assert.equal(await readFile(second, 'utf8'), 'def');
    for (const name of ['../escape', 'CON', 'a\\b', 'x.', '']) await assert.rejects(saveUpload(root, name, 'YWJj'));
    for (const data of ['', '!!!!', 'Y===']) await assert.rejects(saveUpload(root, 'file', data));
  } finally { await rm(root, { recursive: true, force: true }); }
});
