/**
 * Live demo against any OpenAI-compatible endpoint (OpenAI, DeepSeek, vLLM...).
 *
 *   OPENAI_API_KEY=sk-... OPENAI_BASE_URL=https://api.deepseek.com/v1 \
 *   HARNESS_MODEL=deepseek-chat node examples/live.ts "你好，介绍一下你自己"
 *
 * If OPENAI_BASE_URL is omitted it defaults to https://api.openai.com/v1.
 */
import { Agent, defineTool } from '@long/agent-core';
import { OpenAICompatibleProvider } from '@long/ai';
import { loadEnvFile } from './env.ts';

const clock = defineTool({
  name: 'now',
  description: 'Return the current date and time in ISO 8601 format.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  execute: () => ({ now: new Date().toISOString() }),
});

loadEnvFile();
const provider = OpenAICompatibleProvider.fromEnv();
const agent = new Agent({
  provider,
  model: process.env['HARNESS_MODEL'] ?? 'gpt-4o-mini',
  system: 'You are a helpful assistant. Use tools when they help answer accurately.',
  tools: [clock],
  temperature: 0.3,
});

const prompt = process.argv.slice(2).join(' ') || 'What time is it right now?';
const controller = new AbortController();
process.on('SIGINT', () => controller.abort());

try {
  for await (const event of agent.run(prompt, { signal: controller.signal })) {
    switch (event.type) {
      case 'text-delta':
        process.stdout.write(event.text);
        break;
      case 'reasoning-delta':
        process.stderr.write(event.text);
        break;
      case 'tool-call':
        console.log(`\n[tool] ${event.call.name}(${event.call.rawArguments})`);
        break;
      case 'tool-result':
        console.log(`[result] ${event.result.isError ? 'ERROR: ' : ''}${event.result.content}`);
        break;
      case 'error':
        console.error('\n[error]', event.error);
        break;
      case 'done':
        console.log(
          `\n\n[done] steps=${event.result.steps} finish=${event.result.finishReason} tokens=${event.result.usage.totalTokens}`,
        );
        break;
      default:
        break;
    }
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
