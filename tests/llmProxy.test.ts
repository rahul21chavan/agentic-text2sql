import { describe, expect, it, vi } from 'vitest';
import { buildUpstream, handleLlm, validateBody } from '../src/server/llmProxy';
import { createProxyLlm } from '../src/lib/llm';

const body = { provider: 'groq', model: 'openai/gpt-oss-20b', system: 's', user: 'u', temperature: 0 };
const post = (b: unknown, key = 'k') =>
  new Request('http://x/api/llm', { method: 'POST', headers: { 'x-llm-key': key, 'content-type': 'application/json' }, body: JSON.stringify(b) });

describe('validateBody', () => {
  it('rejects bad providers, model ids and huge prompts', () => {
    expect(() => validateBody({ ...body, provider: 'openai' })).toThrow(/provider/);
    expect(() => validateBody({ ...body, model: 'bad model!' })).toThrow(/model/);
    expect(() => validateBody({ ...body, user: 'x'.repeat(50_000) })).toThrow(/larger/);
  });
  it('clamps temperature', () => {
    expect(validateBody({ ...body, temperature: 5 }).temperature).toBe(1);
  });
});

describe('buildUpstream', () => {
  it('sends the key only in a header', () => {
    const g = buildUpstream(validateBody(body), 'secret');
    expect(g.headers.authorization).toBe('Bearer secret');
    expect(JSON.stringify(g.body)).not.toContain('secret');
    const m = buildUpstream(validateBody({ ...body, provider: 'gemini', model: 'gemini-3.6-flash' }), 'secret');
    expect(m.url).not.toContain('secret');
    expect(m.headers['x-goog-api-key']).toBe('secret');
  });
  it('skips Gemini thought parts', () => {
    const m = buildUpstream(validateBody({ ...body, provider: 'gemini', model: 'g' }), 'k');
    const text = m.extract({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'answer' }] } }] });
    expect(text).toBe('answer');
  });
});

describe('handleLlm', () => {
  it('requires a key and POST', async () => {
    expect((await handleLlm(post(body, ''))).status).toBe(401);
    expect((await handleLlm(new Request('http://x/api/llm'))).status).toBe(405);
  });

  it('returns the provider text', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ choices: [{ message: { content: 'SELECT 1' } }] }));
    const res = await handleLlm(post(body), fetchImpl as unknown as typeof fetch);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: 'SELECT 1' });
  });

  it('maps provider rate limits to 429 and passes retry-after through', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429, headers: { 'retry-after': '3' } }));
    const res = await handleLlm(post(body), fetchImpl as unknown as typeof fetch);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('3');
    expect((await res.json()).error).toContain('Rate limit reached');
  });
});

describe('createProxyLlm', () => {
  it('retries a 429 and then succeeds', async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () =>
      ++n === 1 ? new Response('{"error":"slow down"}', { status: 429, headers: { 'retry-after': '0.01' } }) : Response.json({ text: 'ok' }),
    );
    const llm = createProxyLlm({ getKey: () => 'k', fetchImpl: fetchImpl as unknown as typeof fetch });
    const res = await llm({ provider: 'groq', model: 'm' }, { system: 's', user: 'u' });
    expect(res.text).toBe('ok');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('fails fast without a key', async () => {
    const llm = createProxyLlm({ getKey: () => undefined });
    await expect(llm({ provider: 'gemini', model: 'm' }, { system: 's', user: 'u' })).rejects.toThrow(/Gemini key/);
  });
});
