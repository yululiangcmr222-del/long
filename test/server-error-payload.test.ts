import test from 'node:test';
import assert from 'node:assert/strict';
import { errorPayload, localizedError, withRequestLocale } from '../packages/host/src/server-locale.ts';

test('dynamic errors retain creation language and external details', () => {
 const error = localizedError('server.listFiles', { error: new Error('ENOENT: /tmp/private') });
 assert.deepEqual(errorPayload(error), { error: '无法列出文件：ENOENT: /tmp/private' });
 assert.deepEqual(withRequestLocale('en', () => errorPayload(error)), errorPayload(error));
});

test('nested localized errors render to one message', () => {
 const error = localizedError('server.upstream', { status: 502, hint: localizedError('server.checkService'), credential: '' });
 assert.deepEqual(errorPayload(error), { error: error.message });
});

test('external errors are forwarded without inventing translation keys', () => {
 assert.deepEqual(errorPayload(new Error('raw failure')), { error: 'raw failure' });
 assert.deepEqual(errorPayload('plain'), { error: 'plain' });
});
