import test from 'node:test';
import assert from 'node:assert/strict';
import { withRequestLocale } from '../examples/server-locale.ts';
import { saveUpload } from '../examples/file-upload.ts';
import { SkillManager } from '../examples/skill-manager.ts';

test('application validation errors use request language without changing external details', async () => {
 await withRequestLocale('en', async () => {
  await assert.rejects(saveUpload('.', '', ''), /Invalid file name/);
  await assert.rejects(new SkillManager().content('.', 'absent'), /Skill not found/);
 });
 await withRequestLocale('zh-CN', async () => {
  await assert.rejects(saveUpload('.', '', ''), /无效文件名/);
 });
});
