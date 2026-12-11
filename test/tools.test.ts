import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ToolRegistry, defineTool, validateToolArguments } from '@long/agent-core';
import type { JsonObject, ToolCall } from '@long/ai';
import type { ToolContext } from '@long/agent-core';

const context: ToolContext = {
  toolCallId: 'call_1',
  signal: new AbortController().signal,
  messages: [],
};

function makeCall(name: string, args: JsonObject, id = 'call_1'): ToolCall {
  return { id, name, arguments: args, rawArguments: JSON.stringify(args) };
}

const addTool = defineTool({
  name: 'add',
  description: 'Add two numbers',
  parameters: {
    type: 'object',
    properties: { a: { type: 'number' }, b: { type: 'number' } },
    required: ['a', 'b'],
    additionalProperties: false,
  },
  execute: (args: { a: number; b: number }) => ({ sum: args.a + args.b }),
});

test('registry renders diagnostics once and preserves external reasons', async () => {
  const registry = new ToolRegistry([addTool]);
  const { createLocale } = await import('../examples/web/i18n.js');
  const locale = createLocale();
  for (const language of ['en', 'zh-CN']) {
    locale.setLocale(language);
    const result = await registry.execute(makeCall('add', {}), { ...context, translate: locale.t });
    assert.match(result.content, language === 'en' ? /required/ : /必填/);
    assert.equal(result.failure, undefined);
  }
  const unknown = await registry.execute(makeCall('missing', {}), context);
  assert.match(unknown.content, /Unknown tool/);
  const external = new ToolRegistry([{ ...addTool, execute() { throw new Error('code 不能为空。'); } }]);
  locale.setLocale('en');
  assert.match((await external.execute(makeCall('add', { a: 1, b: 2 }), { ...context, translate: locale.t })).content, /code 不能为空。/);
});

test('translation failure cannot skip outcome checks or reject tool results', async () => {
  const registry = new ToolRegistry([{ ...addTool, execute: () => 'x'.repeat(100), outcomeUnknown: () => true }], { maxResultChars: 20 });
  const result = await registry.execute(makeCall('add', { a: 1, b: 2 }), { ...context, translate() { throw Error('translator failed'); } });
  assert.equal(result.outcomeUnknown, true);
  assert.equal(result.isError, true);
  assert.match(result.content, /truncated/);
});

test('serialization failure still evaluates uncertain side effects', async () => {
  const value = { toJSON() { throw Error('json'); }, toString() { throw Error('string'); } };
  const registry = new ToolRegistry([{ ...addTool, execute: () => value, outcomeUnknown: () => true }]);
  const result = await registry.execute(makeCall('add', { a: 1, b: 2 }), context);
  assert.equal(result.outcomeUnknown, true);
  assert.equal(result.isError, true);
});

test('tool input errors do not duplicate large parameters into result metadata', async () => {
  const { ToolInputError } = await import('@long/agent-core');
  const registry = new ToolRegistry([{ ...addTool, execute() { throw new ToolInputError('short', 'feedback.editMissing', { location: 'x'.repeat(200000) }); } }], { maxResultChars: 100 });
  const result = await registry.execute(makeCall('add', { a: 1, b: 2 }), context);
  assert.equal(result.failure, undefined);
  assert.ok(result.content.length < 200);
});

describe('validateToolArguments', () => {
  test('accepts valid arguments', () => {
    assert.deepEqual(validateToolArguments(addTool.parameters, { a: 1, b: 2 }), []);
  });

  test('reports missing required properties with a path', () => {
    const issues = validateToolArguments(addTool.parameters, { a: 1 });
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.path, 'b');
    assert.match(issues[0]?.message ?? '', /required/);
  });

  test('reports type mismatches', () => {
    const issues = validateToolArguments(addTool.parameters, { a: '1', b: 2 });
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.path, 'a');
    assert.match(issues[0]?.message ?? '', /number/);
  });

  test('rejects unknown properties when additionalProperties is false', () => {
    const issues = validateToolArguments(addTool.parameters, { a: 1, b: 2, c: 3 });
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.path, 'c');
    assert.match(issues[0]?.message ?? '', /not an allowed property/);
  });

  test('validates nested objects and arrays', () => {
    const schema: JsonObject = {
      type: 'object',
      properties: {
        tags: { type: 'array', items: { type: 'string', minLength: 2 } },
        meta: {
          type: 'object',
          properties: { level: { type: 'integer', minimum: 1 } },
          required: ['level'],
        },
      },
      required: ['tags'],
    };
    const issues = validateToolArguments(schema, { tags: ['ok', 'x'], meta: { level: 0 } });
    assert.deepEqual(
      issues.map((issue) => `${issue.path}:${issue.message}`),
      ['tags[1]:must be at least 2 characters', 'meta.level:must be >= 1'],
    );
  });

  test('enforces enum and const', () => {
    const schema: JsonObject = {
      type: 'object',
      properties: { mode: { enum: ['fast', 'safe'] } },
      required: ['mode'],
    };
    assert.deepEqual(validateToolArguments(schema, { mode: 'fast' }), []);
    assert.equal(validateToolArguments(schema, { mode: 'other' }).length, 1);
  });

  test('accepts union types', () => {
    const schema: JsonObject = { type: 'object', properties: { id: { type: ['string', 'number'] } } };
    assert.deepEqual(validateToolArguments(schema, { id: 7 }), []);
    assert.deepEqual(validateToolArguments(schema, { id: 'abc' }), []);
    assert.equal(validateToolArguments(schema, { id: true }).length, 1);
  });
});

describe('ToolRegistry', () => {
  test('exposes specs and executes a tool', async () => {
    const registry = new ToolRegistry([addTool]);
    const specs = registry.specs();
    assert.equal(specs.length, 1);
    assert.equal(specs[0]?.name, 'add');

    const result = await registry.execute(makeCall('add', { a: 2, b: 3 }), context);
    assert.equal(result.isError, false);
    assert.equal(result.content, '{\n  "sum": 5\n}');
    assert.equal(result.call.name, 'add');
  });

  test('turns an unknown tool into an error result listing alternatives', async () => {
    const registry = new ToolRegistry([addTool]);
    const result = await registry.execute(makeCall('div', { a: 1 }), context);
    assert.equal(result.isError, true);
    assert.match(result.content, /Unknown tool "div"/);
    assert.match(result.content, /add/);
  });

  test('turns invalid arguments into an error result', async () => {
    const registry = new ToolRegistry([addTool]);
    const result = await registry.execute(makeCall('add', { a: 1 }), context);
    assert.equal(result.isError, true);
    assert.match(result.content, /Invalid arguments for tool "add"/);
    assert.match(result.content, /b is required/);
  });

  test('reports malformed argument JSON without calling the tool', async () => {
    const registry = new ToolRegistry([addTool]);
    const call: ToolCall = {
      id: 'call_1',
      name: 'add',
      arguments: {},
      rawArguments: '{"a":',
      argumentError: 'unexpected end of JSON input',
    };
    const result = await registry.execute(call, context);
    assert.equal(result.isError, true);
    assert.match(result.content, /unexpected end of JSON input/);
  });

  test('turns a thrown error into an error result', async () => {
    const boom = defineTool({
      name: 'boom',
      description: 'always fails',
      parameters: { type: 'object', properties: {} },
      execute: () => {
        throw new Error('kaput');
      },
    });
    const registry = new ToolRegistry([boom]);
    const result = await registry.execute(makeCall('boom', {}), context);
    assert.equal(result.isError, true);
    assert.match(result.content, /kaput/);
  });

  test('serializes non-string return values and passes strings through', async () => {
    const registry = new ToolRegistry([
      defineTool({
        name: 'echo',
        description: 'echo',
        parameters: { type: 'object', properties: {} },
        execute: () => 'plain text',
      }),
    ]);
    const result = await registry.execute(makeCall('echo', {}), context);
    assert.equal(result.content, 'plain text');
  });

  test('validates tool names and duplicates', () => {
    const registry = new ToolRegistry();
    assert.throws(() => registry.register({ ...addTool, name: 'bad name!' }), /Invalid tool name/);
    registry.register(addTool);
    assert.throws(() => registry.register(addTool), /Duplicate tool name/);
  });

  test('truncates oversized results', async () => {
    const verbose = defineTool({
      name: 'verbose',
      description: 'returns a lot of text',
      parameters: { type: 'object', properties: {} },
      execute: () => 'START' + 'x'.repeat(40) + 'ERROR',
    });
    const registry = new ToolRegistry([verbose], { maxResultChars: 10 });
    const result = await registry.execute(makeCall('verbose', {}), context);
    assert.match(result.content, /^START\s*\[truncated: 40 characters omitted\]\s*ERROR$/);
  });
});
