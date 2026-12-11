import test from 'node:test';
import assert from 'node:assert/strict';
import { errorPayload, localizedError, withRequestLocale } from '../examples/server-locale.ts';

test('localized errors carry retranslation metadata and preserve external details', () => {
 const external = new Error('ENOENT: /tmp/private');
 const error = localizedError('server.listFiles', { error: external });
 const payload = errorPayload(error);
 assert.equal(payload.error, '无法列出文件：ENOENT: /tmp/private');
 assert.equal(payload.errorKey, 'server.listFiles');
 assert.deepEqual(payload.errorOptions, { error: 'ENOENT: /tmp/private' });
 assert.equal(payload.errorKey && withRequestLocale('en', () => errorPayload(error).error), 'Cannot list files: ENOENT: /tmp/private');
});

test('nested localized errors stay structured instead of becoming rendered text', () => {
 const payload = errorPayload(localizedError('server.upstream', { status: 502, hint: localizedError('server.checkService'), credential: '' }));
 assert.equal(payload.errorKey, 'server.upstream');
 assert.deepEqual(payload.errorOptions, { status: 502, hint: { errorKey: 'server.checkService', errorOptions: {} }, credential: '' });
});

test('external errors are forwarded without inventing translation keys', () => {
 assert.deepEqual(errorPayload(new Error('raw failure')), { error: 'raw failure' });
 assert.deepEqual(errorPayload('plain'), { error: 'plain' });
});
