import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as coding from '@long/coding-agent';
import { ToolRegistry } from '@long/agent-core';

test('coding package public entry registers tools independently of root source', async () => {
  const registry = new ToolRegistry(coding.createAtomicTools({ only: ['list'], workspace: process.cwd() }));
  const result = await registry.execute({ id: 'list-1', name: 'list', arguments: {}, rawArguments: '{}' }, { toolCallId: 'list-1', signal: new AbortController().signal, messages: [] });
  assert.equal(result.isError, false);
  assert.match(result.content, /package.json/);
});
