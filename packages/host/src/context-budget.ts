import { replayPayload, type Message, type ToolSpec } from '@long/ai';

// A tokenizer-independent approximation, not a provider usage report. Image
// billing depends on model and dimensions; do not count the base64 payload as text.
const estimateText = (value: string): number => Math.ceil(Buffer.byteLength(value, 'utf8') / 3);
const ESTIMATED_TOKENS_PER_IMAGE = 1024;

export function estimateContextBudget(
  messages: readonly Message[],
  tools: readonly ToolSpec[],
  limits: { contextWindow?: number; maxOutputTokens?: number } = {},
  replaySource?: string,
) {
  let imageCount = 0;
  let estimatedInputTokens = tools.length ? estimateText(JSON.stringify(tools)) : 0;
  for (const message of messages) {
    estimatedInputTokens += 4 + estimateText(message.role === 'tool' ? message.modelContent ?? message.content : message.content);
    if (message.role === 'assistant') {
      const reasoning = replayPayload(message, replaySource);
      if (reasoning) estimatedInputTokens += estimateText(typeof reasoning === 'string' ? reasoning : JSON.stringify(reasoning));
      for (const call of message.toolCalls ?? []) {
        const raw = call.rawArguments ?? JSON.stringify(call.arguments ?? {});
        estimatedInputTokens += 4 + estimateText(call.id) + estimateText(call.name) + estimateText(raw);
      }
    } else if (message.role === 'tool') {
      estimatedInputTokens += estimateText(message.toolCallId);
    } else if (message.role === 'user') {
      imageCount += message.images?.length ?? 0;
    }
  }
  const hasContextWindow = typeof limits.contextWindow === 'number' && Number.isFinite(limits.contextWindow) && limits.contextWindow > 0;
  return {
    estimatedInputTokens: estimatedInputTokens + imageCount * ESTIMATED_TOKENS_PER_IMAGE,
    imageCount,
    contextWindow: hasContextWindow ? limits.contextWindow : 131_072,
    contextWindowSource: hasContextWindow ? 'model' : 'default',
    reservedOutputTokens: limits.maxOutputTokens ?? null,
  };
}
