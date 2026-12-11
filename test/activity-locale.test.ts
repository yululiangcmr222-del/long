import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../examples/web/i18n.js';
import {createRunProgress, updateRunProgress, describeRunProgress, describeToolWait} from '../examples/web/run-progress.js';
test('live progress renders current language without replacing run state', () => {
 const progress = createRunProgress();
 try {
 setLocale('en'); assert.match(describeRunProgress(progress), /^Waiting for model/);
 updateRunProgress(progress, {type:'reasoning-delta'}); assert.equal(describeRunProgress(progress), 'Model is thinking');
 setLocale('zh-CN'); assert.equal(describeRunProgress(progress), '模型正在思考');
 setLocale('en'); assert.equal(describeToolWait(3000), 'Running · 3s');
 updateRunProgress(progress, {type:'context-status',status:'start',batch:1,totalBatches:3,estimated:true});
 assert.match(describeRunProgress(progress), /^Compacting context · batch 1\/≈3/);
 } finally {setLocale('zh-CN');}
});
