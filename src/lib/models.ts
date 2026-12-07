import type { ModelRef } from './types';

export interface ModelOption extends ModelRef {
  label: string;
  note?: string;
}

/**
 * Free-tier models checked against the providers' model pages in December 2026.
 * Providers retire models often, so any other model id can be added in the UI.
 */
export const MODEL_OPTIONS: ModelOption[] = [
  { provider: 'groq', model: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B (Groq)' },
  { provider: 'groq', model: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B (Groq)' },
  { provider: 'groq', model: 'qwen/qwen3.8-27b', label: 'Qwen3.8 27B (Groq, preview)' },
  { provider: 'groq', model: 'minimaxai/minimax-m2.7', label: 'MiniMax M2.7 (Groq, preview)' },
  { provider: 'gemini', model: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
  { provider: 'gemini', model: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
];

export const DEFAULT_MODEL: ModelRef = { provider: 'groq', model: 'openai/gpt-oss-120b' };
export const DEFAULT_JUDGE: ModelRef = { provider: 'gemini', model: 'gemini-3.6-flash' };
export const DEFAULT_BENCHMARK_MODELS: ModelRef[] = [
  { provider: 'groq', model: 'openai/gpt-oss-120b' },
  { provider: 'groq', model: 'openai/gpt-oss-20b' },
  { provider: 'groq', model: 'qwen/qwen3.8-27b' },
  { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
];

export function labelFor(m: ModelRef): string {
  return MODEL_OPTIONS.find((o) => o.provider === m.provider && o.model === m.model)?.label ?? `${m.model} (${m.provider})`;
}
