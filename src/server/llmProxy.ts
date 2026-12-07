/**
 * Stateless proxy from the browser to a free-tier LLM provider.
 *
 * The user's own API key arrives in the `x-llm-key` header, is forwarded to
 * the provider for this one request, and is never stored or logged. Replies
 * are normalised to `{ text }` so the agents do not need to know each
 * provider's response format.
 *
 * Uses only Web-standard APIs (Request, Response, fetch), so the same code
 * runs as a Vercel Function and inside the Vite dev server.
 */
import type { Provider } from '../lib/types';

const PROVIDERS: readonly Provider[] = ['groq', 'gemini'];

export interface LlmRequestBody {
  provider: Provider;
  model: string;
  system: string;
  user: string;
  temperature: number;
}

/** Upper bound on prompt size, so a stray request cannot burn the user's quota. */
export const MAX_PROMPT_CHARS = 40_000;
const MODEL_ID = /^[\w.:/-]{1,100}$/;

export class ProxyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function validateBody(raw: unknown): LlmRequestBody {
  if (typeof raw !== 'object' || raw === null) throw new ProxyError(400, 'Body must be a JSON object.');
  const body = raw as Record<string, unknown>;
  if (!PROVIDERS.includes(body.provider as Provider)) throw new ProxyError(400, `provider must be one of: ${PROVIDERS.join(', ')}.`);
  if (typeof body.model !== 'string' || !MODEL_ID.test(body.model)) throw new ProxyError(400, 'Invalid model id.');
  if (typeof body.system !== 'string' || typeof body.user !== 'string' || !body.user.trim()) {
    throw new ProxyError(400, 'system and user must be strings, and user must not be empty.');
  }
  if (body.system.length + body.user.length > MAX_PROMPT_CHARS) {
    throw new ProxyError(413, `Prompt is larger than ${MAX_PROMPT_CHARS} characters.`);
  }
  const temperature = typeof body.temperature === 'number' ? Math.min(Math.max(body.temperature, 0), 1) : 0;
  return { provider: body.provider as Provider, model: body.model, system: body.system, user: body.user, temperature };
}

export interface UpstreamCall {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  extract: (data: unknown) => string;
}

export function buildUpstream(req: LlmRequestBody, apiKey: string): UpstreamCall {
  if (req.provider === 'groq') {
    return {
      url: 'https://api.groq.com/openai/v1/chat/completions',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: {
        model: req.model,
        temperature: req.temperature,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
      },
      extract: (data) => (data as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content ?? '',
    };
  }
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:generateContent`,
    headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' },
    body: {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig: { temperature: req.temperature },
    },
    extract: (data) => {
      const d = data as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
      // Skip "thought" parts from thinking models; keep only the answer.
      return (d.candidates?.[0]?.content?.parts ?? [])
        .filter((p) => !p.thought)
        .map((p) => p.text ?? '')
        .join('');
    },
  };
}

function json(status: number, payload: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
  });
}

/** Pulls a readable message out of a provider error body without echoing anything sensitive. */
async function upstreamMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string } | { error?: { message?: string } }[];
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const err = first?.error;
    const message = typeof err === 'string' ? err : err?.message;
    if (message) return message.slice(0, 300);
  } catch {
    // Not JSON.
  }
  return `Provider returned HTTP ${res.status}.`;
}

export async function handleLlm(request: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (request.method !== 'POST') return json(405, { error: 'Use POST.' }, { allow: 'POST' });
  const apiKey = request.headers.get('x-llm-key')?.trim();
  if (!apiKey) return json(401, { error: 'Missing API key. Add your free Groq or Gemini key in Settings.' });

  let body: LlmRequestBody;
  try {
    body = validateBody(await request.json());
  } catch (err) {
    if (err instanceof ProxyError) return json(err.status, { error: err.message });
    return json(400, { error: 'Body must be valid JSON.' });
  }

  const upstream = buildUpstream(body, apiKey);
  let res: Response;
  try {
    res = await fetchImpl(upstream.url, {
      method: 'POST',
      headers: upstream.headers,
      body: JSON.stringify(upstream.body),
      signal: request.signal,
    });
  } catch {
    return json(502, { error: `Could not reach ${body.provider}.` });
  }
  if (!res.ok) {
    const status = res.status === 401 || res.status === 403 ? 401 : res.status === 429 ? 429 : res.status === 400 || res.status === 404 ? 400 : 502;
    const retryAfter = res.headers.get('retry-after');
    return json(status, { error: `${body.provider}: ${await upstreamMessage(res)}` }, retryAfter ? { 'retry-after': retryAfter } : {});
  }
  const data = await res.json().catch(() => null);
  const text = data ? upstream.extract(data) : '';
  if (!text) return json(502, { error: `${body.provider} returned an empty answer.` });
  return json(200, { text });
}
