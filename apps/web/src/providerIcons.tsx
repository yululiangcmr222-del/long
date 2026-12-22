import type { ComponentType, SVGProps } from 'react';
import Claude from '@lobehub/icons/es/Claude';
import DeepSeek from '@lobehub/icons/es/DeepSeek';
import Gemini from '@lobehub/icons/es/Gemini';
import Kimi from '@lobehub/icons/es/Kimi';
import Minimax from '@lobehub/icons/es/Minimax';
import Mistral from '@lobehub/icons/es/Mistral';
import Ollama from '@lobehub/icons/es/Ollama';
import OpenAI from '@lobehub/icons/es/OpenAI';
import OpenRouter from '@lobehub/icons/es/OpenRouter';
import Qwen from '@lobehub/icons/es/Qwen';
import Zhipu from '@lobehub/icons/es/Zhipu';

type BrandIcon = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string }>;

// Official vendor marks from @lobehub/icons (mono variants follow currentColor).
const ICONS: Record<string, BrandIcon> = {
  deepseek: DeepSeek,
  openai: OpenAI,
  anthropic: Claude,
  google: Gemini,
  qwen: Qwen,
  glm: Zhipu,
  kimi: Kimi,
  minimax: Minimax,
  openrouter: OpenRouter,
  ollama: Ollama,
  mistral: Mistral,
};

export function providerKeyFor(modelKey?: string, providerName?: string): string {
  const text = `${modelKey ?? ''} ${providerName ?? ''}`.toLowerCase();
  if (/deepseek/.test(text)) return 'deepseek';
  if (/openai|chatgpt|(^|[\s/])gpt-|(^|[\s/])o[134]([\s/-]|$)/.test(text)) return 'openai';
  if (/anthropic|claude/.test(text)) return 'anthropic';
  if (/gemini|google/.test(text)) return 'google';
  if (/qwen|tongyi|dashscope/.test(text)) return 'qwen';
  if (/glm|zhipu|chatglm/.test(text)) return 'glm';
  if (/kimi|moonshot/.test(text)) return 'kimi';
  if (/minimax/.test(text)) return 'minimax';
  if (/openrouter/.test(text)) return 'openrouter';
  if (/ollama/.test(text)) return 'ollama';
  if (/mistral/.test(text)) return 'mistral';
  const prefix = (modelKey ?? '').split('/')[0]?.toLowerCase();
  if (prefix && ICONS[prefix]) return prefix;
  return 'generic';
}

export function ProviderIcon({ modelKey, providerName, className }: { modelKey?: string; providerName?: string; className?: string }) {
  const Icon = ICONS[providerKeyFor(modelKey, providerName)];
  if (!Icon) {
    return (
      <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="4.5" y="4.5" width="15" height="15" rx="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="12" cy="12" r="2.4" fill="currentColor" />
      </svg>
    );
  }
  return <Icon className={className} aria-hidden="true" focusable="false" />;
}
