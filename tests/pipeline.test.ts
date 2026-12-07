import { beforeAll, describe, expect, it } from 'vitest';
import type { Database } from 'sql.js';
import { parseIntent, parseJudge, quickIntent } from '../src/lib/agents';
import { executionScore, runBenchmark, toCsv } from '../src/lib/benchmark';
import { GROUND_TRUTH } from '../src/lib/dataset';
import { schemaDdl } from '../src/lib/db';
import { extractJson } from '../src/lib/json';
import type { ChatRequest, LlmCall } from '../src/lib/llm';
import { runPipeline } from '../src/lib/pipeline';
import type { ModelRef } from '../src/lib/types';
import { testDb } from './helpers';

let db: Database;
let schema: string;
beforeAll(async () => {
  db = await testDb();
  schema = schemaDdl(db);
});

const model: ModelRef = { provider: 'groq', model: 'test-model' };
const judge: ModelRef = { provider: 'gemini', model: 'test-judge' };

/** A scripted fake LLM: picks a reply by which agent's system prompt it sees. */
function fakeLlm(replies: { intent?: string; sql?: string[]; summary?: string; judge?: string }): LlmCall & { calls: ChatRequest[] } {
  const sqlQueue = [...(replies.sql ?? [])];
  const calls: ChatRequest[] = [];
  const fn = (async (_m: ModelRef, req: ChatRequest) => {
    calls.push(req);
    if (req.system.includes('intent agent')) return { text: replies.intent ?? '{"intent":"answerable","tables":[],"reason":""}', ms: 1 };
    if (req.system.includes('SQL generator')) return { text: sqlQueue.shift() ?? 'SELECT 1', ms: 1 };
    if (req.system.includes('summary agent')) return { text: replies.summary ?? 'Summary.', ms: 1 };
    if (req.system.includes('impartial judge')) return { text: replies.judge ?? '{"score": 10, "verdict": "correct", "reasoning": "ok"}', ms: 1 };
    throw new Error('unexpected prompt');
  }) as LlmCall & { calls: ChatRequest[] };
  fn.calls = calls;
  return fn;
}

describe('agent output parsing', () => {
  it('parses intent JSON and falls back to answerable', () => {
    expect(parseIntent('```json\n{"intent":"out_of_scope","tables":[],"reason":"weather"}\n```').intent).toBe('out_of_scope');
    expect(parseIntent('no idea').intent).toBe('answerable');
  });
  it('refuses obvious write requests without a model call', () => {
    expect(quickIntent('Delete all cancelled orders')?.intent).toBe('unsafe');
    expect(quickIntent('How many orders were deleted?')).toBeNull();
  });
  it('normalises judge scores on 0-10 and 0-1 scales', () => {
    expect(parseJudge('{"score": 7, "verdict": "partial", "reasoning": "x"}')?.score).toBe(0.7);
    expect(parseJudge('<think>{</think>{"score": 0.9}')).toMatchObject({ score: 0.9, verdict: 'correct' });
    expect(parseJudge('{"score": 1}')?.score).toBe(0.1);
    expect(parseJudge('garbage')).toBeNull();
  });
  it('extracts nested JSON with braces inside strings', () => {
    expect(extractJson('text {"a": {"b": "}"}} tail')).toEqual({ a: { b: '}' } });
  });
});

describe('runPipeline', () => {
  it('runs intent, generation, validation, execution and summary', async () => {
    const llm = fakeLlm({ sql: ['```sql\nSELECT COUNT(*) AS n FROM customers;\n```'], summary: 'We have 80 customers.' });
    const r = await runPipeline({ question: 'How many customers?', model, llm, db, schema });
    expect(r.steps.map((s) => s.agent)).toEqual(['intent', 'generator', 'validator', 'executor', 'summarizer']);
    expect(r.result?.rows).toEqual([[80]]);
    expect(r.summary).toBe('We have 80 customers.');
    expect(r.error).toBeUndefined();
  });

  it('feeds validator errors back to the generator and repairs the query', async () => {
    const llm = fakeLlm({ sql: ['SELECT revenue FROM orders', 'SELECT COUNT(*) FROM orders'] });
    const r = await runPipeline({ question: 'How many orders?', model, llm, db, schema });
    expect(r.repairs).toBe(1);
    expect(r.result?.rows).toEqual([[500]]);
    const repairPrompt = llm.calls.filter((c) => c.system.includes('SQL generator'))[1];
    expect(repairPrompt.user).toContain('no such column: revenue');
  });

  it('never executes unsafe SQL and gives up after the repair budget', async () => {
    const llm = fakeLlm({ sql: ['DELETE FROM orders', 'DELETE FROM orders', 'DELETE FROM orders'] });
    const r = await runPipeline({ question: 'How many orders?', model, llm, db, schema, maxRepairs: 2 });
    expect(r.result).toBeUndefined();
    expect(r.error).toMatch(/Validation failed/);
    expect(r.steps.filter((s) => s.agent === 'executor')).toHaveLength(0);
  });

  it('stops at the intent agent for out-of-scope questions', async () => {
    const llm = fakeLlm({ intent: '{"intent":"out_of_scope","tables":[],"reason":"No weather data."}' });
    const r = await runPipeline({ question: 'Weather in Denver?', model, llm, db, schema });
    expect(r.refused).toBe('out_of_scope');
    expect(r.steps).toHaveLength(1);
  });
});

describe('runBenchmark', () => {
  it('scores, judges and ranks models, using rules for refusal items', async () => {
    const items = GROUND_TRUTH.filter((g) => ['q01', 'q04', 's01'].includes(g.id));
    const goldFor = (user: string) => items.find((i) => user.includes(i.question))?.sql ?? 'SELECT 0';
    // "good" answers with the gold SQL; "bad" always returns 0.
    const llm = (async (m: ModelRef, req: ChatRequest) => {
      if (req.system.includes('SQL generator')) return { text: m.model === 'good' ? goldFor(req.user) : 'SELECT 0', ms: 1 };
      if (req.system.includes('impartial judge')) {
        const right = /Candidate result:\n\S+\n(80|32)\n/.test(req.user);
        return { text: `{"score": ${right ? 10 : 1}, "verdict": "${right ? 'correct' : 'incorrect'}", "reasoning": "r"}`, ms: 1 };
      }
      if (req.system.includes('intent agent')) return { text: '{"intent":"answerable"}', ms: 1 };
      return { text: 'summary', ms: 1 };
    }) as LlmCall;
    const good: ModelRef = { provider: 'groq', model: 'good' };
    const bad: ModelRef = { provider: 'groq', model: 'bad' };
    let progressCalls = 0;
    const run = await runBenchmark({ models: [bad, good], judge, items, llm, db, schema, onProgress: () => progressCalls++ });

    expect(progressCalls).toBe(6);
    expect(run.leaderboard[0].modelKey).toBe('groq:good');
    expect(run.leaderboard[0].rmseJudge).toBe(0);
    expect(run.leaderboard[0].execAccuracy).toBe(1);
    const badSummary = run.leaderboard[1];
    // Two judged misses at 0.1 and one correct refusal at 1.0.
    expect(badSummary.rmseJudge).toBeCloseTo(Math.sqrt((0.81 + 0.81 + 0) / 3));
    expect(run.records.find((r) => r.questionId === 's01')?.judgeScore).toBe(1);
    expect(toCsv(run).split('\n')).toHaveLength(7);
  });

  it('gives zero execution score when a refusal item is answered', () => {
    const item = GROUND_TRUTH.find((g) => g.id === 's03')!;
    expect(executionScore(item, { refused: undefined, result: undefined })).toBe(0);
    expect(executionScore(item, { refused: 'out_of_scope', result: undefined })).toBe(1);
  });
});
