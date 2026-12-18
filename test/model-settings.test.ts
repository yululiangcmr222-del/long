import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { ModelSettingsStore, modelExtra } from '../packages/host/src/model-settings.ts';
import { withRequestLocale } from '../packages/host/src/server-locale.ts';
import { createChatServer } from '../packages/host/src/chat-server.ts';

const defaults = { baseUrl: 'https://example.com/v1', apiKey: 'secret-test', models: ['model-a'], defaultModel: 'model-a' };
test('reasoning switches validate, survive edits and reload, and can be reset', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-reasoning-settings-'));
  try {
    const store = new ModelSettingsStore(directory, defaults);
    await store.load();
    const config = structuredClone(store.value);
    config.providers[0]!.replayReasoningContent = false;
    config.providers[0]!.requireEmptyReasoningContent = true;
    await store.save(config);
    delete config.providers[0]!.replayReasoningContent;
    delete config.providers[0]!.requireEmptyReasoningContent;
    config.providers[0]!.name = 'renamed';
    await store.save(config);
    const restored = new ModelSettingsStore(directory);
    await restored.load();
    assert.equal(restored.value.providers[0]!.replayReasoningContent, false);
    assert.equal(restored.value.providers[0]!.requireEmptyReasoningContent, true);
    for (const key of ['replayReasoningContent', 'requireEmptyReasoningContent']) {
      const invalid = structuredClone(restored.value);
      Object.assign(invalid.providers[0]!, { [key]: 'false' });
      await assert.rejects(restored.save(invalid), /必须为布尔值/);
    }
    config.providers[0]!.replayReasoningContent = true;
    config.providers[0]!.requireEmptyReasoningContent = false;
    await restored.save(config);
    await restored.load();
    assert.notEqual(restored.value.providers[0]!.replayReasoningContent, false);
    assert.equal(restored.value.providers[0]!.requireEmptyReasoningContent, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('effective output reservation must leave a positive input budget', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-input-budget-'));
  try {
    const store = new ModelSettingsStore(directory, defaults);
    await store.load();
    const original = structuredClone(store.value);
    for (const global of [false, true]) {
      const config = structuredClone(original);
      const model = config.providers[0]!.models[0]!;
      model.contextWindow = 8192;
      model.maxOutputTokens = 8192;
      if (global) config.compaction = { reserveTokens: 1024 };
      else model.reserveTokens = 1024;
      await assert.rejects(store.save(config));
      assert.deepEqual(store.value, original);
      model.maxOutputTokens = 4096;
      await store.save(config);
      await store.save(original);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('legacy zero-budget files identify the model and repair fields without rewriting configuration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-legacy-budget-'));
  try {
    const store = new ModelSettingsStore(directory, defaults);
    const config = store.value;
    Object.assign(config.providers[0]!.models[0]!, {contextWindow:8192, maxOutputTokens:8192});
    const source = JSON.stringify(config);
    await writeFile(join(directory, 'models.json'), source);
    for (const locale of ['en', 'zh-CN']) {
      await withRequestLocale(locale, () => assert.rejects(store.load(), error => {
        assert.match((error as Error).message, /default\/model-a/);
        assert.match((error as Error).message, /maxOutputTokens/);
        assert.match((error as Error).message, /8192/);
        assert.match((error as Error).message, locale === 'en' ? /Invalid context budget/ : /上下文预算无效/);
        return true;
      }));
    }
    assert.equal(await readFile(join(directory, 'models.json'), 'utf8'), source);
    config.providers[0]!.models[0]!.maxOutputTokens = 4096;
    await writeFile(join(directory, 'models.json'), JSON.stringify(config));
    await store.load();
    assert.equal(store.resolve('default/model-a')?.model.maxOutputTokens,4096);
  } finally { await rm(directory, { recursive:true, force:true }); }
});

test('empty catalog can be configured, cleared and restored without fabricated defaults', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-empty-models-'));
  try {
    const store = new ModelSettingsStore(directory);
    await store.load();
    assert.deepEqual(store.value, { version: 2, providers: [], defaultModel: '' });
    await store.save(defaults);
    assert.equal(store.value.defaultModel, 'default/model-a');
    const connectionOnly: import('../packages/host/src/model-settings.ts').ModelCatalog = JSON.parse(JSON.stringify(store.value));
    connectionOnly.providers[0]!.models = [];
    connectionOnly.defaultModel = '';
    await store.save(connectionOnly);
    assert.equal(store.resolve('default/model-a'), undefined);
    assert.equal(store.value.defaultModel, '');
    await assert.rejects(store.save({ ...connectionOnly, defaultModel: 'default/model-id' }));
    await store.save({ version: 2, providers: [], defaultModel: '' });
    const restored = new ModelSettingsStore(directory, defaults);
    await restored.load();
    assert.deepEqual(restored.value, store.value);
    await assert.rejects(store.save({ version: 2, providers: [], defaultModel: 'missing' }));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('initial provider URL and model follow the selected credential', async () => {
  const names = ['OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_BASE_URL', 'HARNESS_MODEL', 'HARNESS_MODELS', 'HARNESS_MODE'];
  const previous = names.map(name => process.env[name]);
  try {
    for (const [openai, deepseek, expectedHost, expectedModel] of [
      ['openai-test', undefined, 'api.openai.com', 'gpt-4.1'],
      [undefined, 'deepseek-test', 'api.deepseek.com', 'deepseek-chat'],
      ['openai-test', 'deepseek-test', 'api.openai.com', 'gpt-4.1'],
    ]) {
      for (const name of names) delete process.env[name];
      if (openai) process.env['OPENAI_API_KEY'] = openai;
      if (deepseek) process.env['DEEPSEEK_API_KEY'] = deepseek;
      const directory = await mkdtemp(join(tmpdir(), 'long-initial-models-'));
      const server = createChatServer({ dataDir: directory, workspace: directory });
      try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address(); assert.ok(address && typeof address !== 'string');
        const config = await fetch(`http://127.0.0.1:${address.port}/api/model-settings`).then(response => response.json());
        assert.equal(new URL(config.providers[0].baseUrl).hostname, expectedHost);
        assert.equal(config.providers[0].models[0].id, expectedModel);
        assert.equal(config.providers[0].apiKey, undefined);
      } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await rm(directory, { recursive: true, force: true });
      }
    }
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});

test('legacy migration, redaction, independent credentials and endpoint changes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-models-'));
  try {
    await writeFile(join(directory, 'models.json'), JSON.stringify(defaults));
    const store = new ModelSettingsStore(directory, defaults);
    await store.load();
    assert.equal(store.value.defaultModel, 'default/model-a');
    assert.ok(!JSON.stringify(store.publicView()).includes('secret-test'));
    const config = store.publicView();
    config.providers.push({ ...config.providers[0]!, id: 'other', name: 'Other' });
    await store.save(config);
    assert.equal(store.value.providers[0]!.apiKey, 'secret-test');
    assert.equal(store.value.providers[1]!.apiKey, '');
    assert.equal(store.resolve('model-a'), undefined);
    assert.equal(store.resolve('other/model-a')?.provider.id, 'other');
    const changed = store.publicView();
    changed.providers[0]!.baseUrl = 'http://localhost:11434/v1';
    await store.save(changed);
    assert.equal(store.value.providers[0]!.apiKey, '');
    const restored = new ModelSettingsStore(directory, defaults);
    await restored.load();
    assert.deepEqual(restored.value, store.value);
    await assert.rejects(store.save({ ...config, defaultModel: 'missing' }));
    await assert.rejects(store.save({ ...config, providers: [config.providers[0], config.providers[0]] }));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('global compaction defaults resolve per field without freezing inherited values after restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'long-defaults-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new ModelSettingsStore(directory, defaults);
  const config = store.publicView();
  config.compaction = { autoCompact: false, reserveTokens: 2000, keepRecentTokens: 1000, maxSummaryTokens: 800 };
  config.providers[0]!.models.push({ id: 'small', name: 'Small', contextWindow: 4096, tokenParameter: 'max_tokens', autoCompact: true, reserveTokens: 512 });
  await store.save(config);
  const reopened = new ModelSettingsStore(directory);
  await reopened.load();
  assert.equal(reopened.resolve('model-a')!.model.autoCompact, false);
  const small = reopened.resolve('default/small')!.model;
  assert.equal(small.autoCompact, true);
  assert.equal(small.reserveTokens, 512);
  assert.equal(small.keepRecentTokens, 1000);
  assert.equal(small.maxSummaryTokens, 800);
  assert.deepEqual(modelExtra(small), {});
  const draft = reopened.publicView();
  assert.equal(draft.providers[0]!.models[1]!.keepRecentTokens, undefined);
  draft.compaction!.keepRecentTokens = 3584;
  await assert.rejects(reopened.save(draft));
  assert.equal(reopened.resolve('small')!.model.keepRecentTokens, 1000);
  draft.compaction!.keepRecentTokens = 1500;
  await reopened.save(draft);
  assert.equal(reopened.resolve('small')!.model.keepRecentTokens, 1500);
});

test('model parameter validation and request mapping', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-params-'));
  try {
    const store = new ModelSettingsStore(directory, defaults);
    const config = store.publicView();
    config.providers[0]!.models[0] = { id: 'model-a', name: 'A', tokenParameter: 'max_completion_tokens', contextWindow: 10000, maxOutputTokens: 2000, temperature: 0, reasoningEffort: 'high' };
    await store.save(config);
    const model = store.resolve('default/model-a')!.model;
    assert.deepEqual(modelExtra(model), { max_completion_tokens: 2000, reasoning_effort: 'high' });
    assert.deepEqual(modelExtra(model, 'low'), { max_completion_tokens: 2000, reasoning_effort: 'low' });
    const target = config.providers[0]!.models[0]!;
    Object.assign(target, { autoCompact: false, reserveTokens: 3000, keepRecentTokens: 2000, maxSummaryTokens: 800 });
    await store.save(config);
    assert.deepEqual(store.resolve('default/model-a')!.model, target);
    for (const invalid of [{autoCompact: 0}, {reserveTokens: -1}, {keepRecentTokens: 7000}, {maxSummaryTokens: 1.5}]) {
      const copy = structuredClone(config);
      Object.assign(copy.providers[0]!.models[0]!, invalid);
      await assert.rejects(store.save(copy));
    }
    config.providers[0]!.models[0]!.temperature = 10;
    await assert.rejects(store.save(config));
    assert.equal(store.resolve('default/model-a')!.model.temperature, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('settings API authentication, model discovery and provider-specific chat routing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'long-settings-api-'));
  const requests: Array<{ auth: string | undefined; body: any }> = [];
  const upstream = createServer(async (req, res) => {
    if (req.url === '/v1/models' && req.headers.authorization === 'Bearer rejected') {
      res.writeHead(401); res.end('sensitive upstream body'); return;
    }
    if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'shared' }] })); return; }
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({ auth: req.headers.authorization, body: JSON.parse(body) });
    res.setHeader('content-type', 'text/event-stream');
    res.end('data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  const upstreamAddress = upstream.address(); assert.ok(upstreamAddress && typeof upstreamAddress !== 'string');
  const server = createChatServer({ dataDir: directory, workspace: directory });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const config = await fetch(`${base}/api/model-settings`).then((res) => res.json());
    assert.deepEqual(config.providers, []);
    assert.equal(config.defaultModel, '');
    assert.equal((await fetch(`${base}/api/model-settings`, { headers: { origin: 'https://evil.example' } })).status, 403);
    const body = JSON.stringify({ version: 2, defaultModel: 'one/shared', providers: ['one', 'two'].map((id) => ({
      id, name: id, baseUrl: `http://127.0.0.1:${upstreamAddress.port}/v1`, apiKey: `${id}-secret`,
      models: [{ id: 'shared', maxOutputTokens: 123, tokenParameter: 'max_completion_tokens', reasoningEffort: 'high' }],
    })) });
    const headers = { 'content-type': 'application/json', 'x-long-settings-token': config.token };
    assert.equal((await fetch(`${base}/api/model-settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body })).status, 403);
    const saved = await fetch(`${base}/api/model-settings`, { method: 'PUT', headers, body });
    assert.equal(saved.status, 200); assert.ok(!(await saved.text()).includes('one-secret'));
    const info = await fetch(`${base}/api/info`).then((res) => res.json());
    assert.deepEqual(info.models, ['one/shared', 'two/shared']);
    const discovered = await fetch(`${base}/api/model-settings`, { method: 'POST', headers, body: JSON.stringify({ providerId: 'two' }) }).then((r) => r.json());
    assert.deepEqual(discovered.models, ['shared']);
    const { workspaces } = await fetch(`${base}/api/workspaces`).then((r) => r.json());
    const { session } = await fetch(`${base}/api/sessions`, { method: 'POST', headers, body: JSON.stringify({ workspaceId: workspaces[0].id, model: 'two/shared', thinking: 'low' }) }).then((r) => r.json());
    assert.equal(session.thinking, 'low');
    const chat = await fetch(`${base}/api/chat`, { method: 'POST', headers, body: JSON.stringify({ sessionId: session.id, message: 'hi' }) });
    assert.ok((await chat.text()).includes('hello'));
    assert.equal(requests[0]!.auth, 'Bearer two-secret');
    assert.equal(requests[0]!.body.model, 'shared');
    assert.equal(requests[0]!.body.reasoning_effort, 'low');
    assert.equal(requests[0]!.body.max_completion_tokens, 123);
    assert.equal(requests[0]!.body.max_tokens, undefined);
    const restored = await fetch(`${base}/api/sessions/${session.id}`).then((r) => r.json());
    assert.equal(restored.session.model, 'two/shared'); assert.equal(restored.session.thinking, 'low');
    const rejected = JSON.parse(body);
    rejected.providers[1].apiKey = 'rejected';
    await fetch(`${base}/api/model-settings`, { method: 'PUT', headers, body: JSON.stringify(rejected) });
    const failed = await fetch(`${base}/api/model-settings`, { method: 'POST', headers, body: JSON.stringify({ providerId: 'two' }) });
    assert.equal(failed.status, 502);
    const failure = await failed.json();
    assert.equal(failure.upstreamStatus, 401);
    assert.match(failure.error, /鉴权失败/);
    assert.ok(!JSON.stringify(failure).includes('sensitive upstream body'));
  } finally {
    server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise<void>((r) => server.close(() => r())), new Promise<void>((r) => upstream.close(() => r()))]);
    await rm(directory, { recursive: true, force: true });
  }
});
