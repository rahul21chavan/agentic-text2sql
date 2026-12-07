import type { ModelRef, Provider } from './types';

export interface ChatRequest {
  system: string;
  user: string;
  temperature?: number;
}

export interface ChatResponse {
  text: string;
  ms: number;
}

/** Any function that sends one prompt to one model. The pipeline only depends on this. */
export type LlmCall = (model: ModelRef, req: ChatRequest, signal?: AbortSignal) => Promise<ChatResponse>;

export class LlmError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

export interface ProxyLlmOptions {
  endpoint?: string;
  getKey: (provider: Provider) => string | undefined;
  /** Minimum gap between two calls to the same model, per provider, to stay under free-tier rate limits. */
  minIntervalMs?: Partial<Record<Provider, number>>;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Calls the serverless proxy with the user's own key. Calls to one provider
 * are spaced out, and 429 or 5xx answers are retried with backoff.
 */
export function createProxyLlm(opts: ProxyLlmOptions): LlmCall {
  const endpoint = opts.endpoint ?? '/api/llm';
  const fetchImpl = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const maxRetries = opts.maxRetries ?? 3;
  const nextSlot: Record<string, number> = {};

  return async (model, req, signal) => {
    const key = opts.getKey(model.provider);
    if (!key) throw new LlmError(401, `Add your free ${model.provider === 'groq' ? 'Groq' : 'Gemini'} key in Settings.`);
    for (let attempt = 0; ; attempt++) {
      const gap = opts.minIntervalMs?.[model.provider] ?? 0;
      const now = Date.now();
      // Free-tier limits apply per model, so each model gets its own queue.
      const lane = `${model.provider}:${model.model}`;
      const slot = Math.max(now, nextSlot[lane] ?? 0);
      nextSlot[lane] = slot + gap;
      if (slot > now) await sleep(slot - now, signal);

      const started = performance.now();
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-llm-key': key },
        body: JSON.stringify({ provider: model.provider, model: model.model, ...req }),
        signal,
      });
      const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (res.ok && typeof body.text === 'string') return { text: body.text, ms: performance.now() - started };

      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= maxRetries) throw new LlmError(res.status, body.error ?? `HTTP ${res.status}`);
      const retryAfter = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt;
      await sleep(Math.min(wait, 30_000), signal);
    }
  };
}
