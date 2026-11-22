/**
 * Offline demo: no API key, no network.
 *
 * Run with `npm run demo` (or `node examples/demo.ts`).
 *
 * The point of this demo is the doctrine: the agent gets low-level tools
 * (list / read / write / ... / shell), never task-specific ones.
 * Everything it shows here — listing a project, reporting files — is composed
 * from those primitives.
 */
import { Agent, ToolRegistry } from '@long/agent-core';
import { MockProvider, textTurn, toolCallTurn } from '@long/ai';
import { createAtomicTools } from '@long/coding-agent';

const workspace = process.cwd();

const agent = new Agent({
  provider: new MockProvider([
    toolCallTurn([{ id: 'call_1', name: 'list', arguments: { path: '.' } }], {
      usage: { inputTokens: 132, outputTokens: 24 },
    }),
    textTurn(
      [
        '这是工作区根目录的内容（来自 `list` 工具）：',
        '',
        '- `packages/` — harness 各能力包源码',
        '- `examples/` — demo、live、对话页面',
        '- `test/` — 测试',
        '',
        '注意：没有「列项目文件」这种业务工具，`list` 是通用原语，模型自己决定用它。',
      ].join('\n'),
      { usage: { inputTokens: 168, outputTokens: 56 } },
    ),
  ]),
  model: 'mock-model',
  system: 'You are an agent with low-level tools. Compose them to answer.',
  tools: new ToolRegistry(createAtomicTools({ workspace, allowShell: true, allowNetwork: true })),
});

for await (const event of agent.run('看看工作区里有什么')) {
  switch (event.type) {
    case 'step-start':
      console.log(`\n--- step ${event.step} ---`);
      break;
    case 'text-delta':
      process.stdout.write(event.text);
      break;
    case 'tool-call':
      console.log(`[tool call] ${event.call.name} ${JSON.stringify(event.call.arguments)}`);
      break;
    case 'tool-result':
      console.log(`[tool result] ${event.result.isError ? 'ERROR ' : ''}${event.result.content.slice(0, 600)}`);
      break;
    case 'step-finish':
      console.log(`\n[finish] ${event.finishReason} (${event.usage.totalTokens} tokens)`);
      break;
    case 'error':
      console.error(`[error] ${String(event.error)}`);
      break;
    case 'done': {
      const { result } = event;
      console.log(
        `\n[done] steps=${result.steps} finish=${result.finishReason} tokens=${result.usage.totalTokens}`,
      );
      console.log(`[history] ${result.messages.map((message) => message.role).join(' -> ')}`);
      break;
    }
    case 'reasoning-delta':
      break;
  }
}
