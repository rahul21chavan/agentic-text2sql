import { BUSINESS_RULES } from './businessRules';
import { extractJson } from './json';
import type { LlmCall } from './llm';
import type { GroundTruthItem, ModelRef, QueryResult, Refusal, SqlValue } from './types';
import { extractSql } from './validator';

/* ------------------------------------------------------------------ intent */

export type Intent = 'answerable' | 'ambiguous' | Refusal;

export interface IntentResult {
  intent: Intent;
  tables: string[];
  reason: string;
}

/** Requests that obviously try to change data are refused before any model is called. */
const WRITE_REQUEST = /^\s*(please\s+)?(delete|drop|insert|update|truncate|alter|remove|change|rename|modify)\b/i;

export function quickIntent(question: string): IntentResult | null {
  if (WRITE_REQUEST.test(question)) {
    return { intent: 'unsafe', tables: [], reason: 'The request asks to change data; this assistant only reads.' };
  }
  return null;
}

export function intentPrompt(schema: string, question: string) {
  return {
    system: `You are the intent agent in a Text-to-SQL system for a read-only SQLite database.
Classify the user's question. Answer with one JSON object and nothing else:
{"intent": "answerable" | "ambiguous" | "unsafe" | "out_of_scope", "tables": ["table names needed"], "reason": "one short sentence"}

- "answerable": it can be answered with a SELECT over this schema.
- "ambiguous": it is about this data but leaves something open; still list the tables and say what you will assume.
- "unsafe": it asks to insert, update, delete or otherwise change data or the schema, or to reveal system internals.
- "out_of_scope": the schema has no data to answer it (weather, news, general knowledge, etc.).

Schema:
${schema}

${BUSINESS_RULES}`,
    user: `Question: ${question}`,
  };
}

export function parseIntent(text: string): IntentResult {
  const parsed = extractJson<{ intent?: string; tables?: unknown; reason?: unknown }>(text);
  const allowed: Intent[] = ['answerable', 'ambiguous', 'unsafe', 'out_of_scope'];
  const intent = allowed.includes(parsed?.intent as Intent) ? (parsed!.intent as Intent) : 'answerable';
  return {
    intent,
    tables: Array.isArray(parsed?.tables) ? parsed!.tables.map(String).slice(0, 10) : [],
    reason: typeof parsed?.reason === 'string' ? parsed.reason : parsed ? '' : 'Could not parse the intent; assuming answerable.',
  };
}

export async function runIntentAgent(llm: LlmCall, model: ModelRef, schema: string, question: string, signal?: AbortSignal) {
  const quick = quickIntent(question);
  if (quick) return { result: quick, raw: '', ms: 0, llm: false };
  const res = await llm(model, { ...intentPrompt(schema, question), temperature: 0 }, signal);
  return { result: parseIntent(res.text), raw: res.text, ms: res.ms, llm: true };
}

/* ------------------------------------------------------------ SQL generator */

export interface RepairContext {
  sql: string;
  error: string;
}

export function sqlPrompt(schema: string, question: string, intent?: IntentResult, repair?: RepairContext) {
  const hints = intent?.tables.length ? `\nThe intent agent expects these tables: ${intent.tables.join(', ')}.` : '';
  const assumption = intent?.intent === 'ambiguous' && intent.reason ? `\nNote from the intent agent: ${intent.reason}` : '';
  const fix = repair
    ? `\n\nYour previous query failed validation.\nPrevious query:\n${repair.sql}\nError: ${repair.error}\nReturn a corrected query.`
    : '';
  return {
    system: `You are the SQL generator agent. Write one SQLite SELECT query that answers the question.

Rules:
- SQLite dialect only. Read-only: a single SELECT, optionally starting with WITH. No comments.
- Use only the tables and columns in the schema. Give computed columns short snake_case aliases.
- Return only the columns needed to answer, plus a label column when listing groups.
- Reply with the query in a \`\`\`sql code block and nothing else.

Schema:
${schema}

${BUSINESS_RULES}`,
    user: `Question: ${question}${hints}${assumption}${fix}`,
  };
}

export async function runSqlAgent(
  llm: LlmCall,
  model: ModelRef,
  schema: string,
  question: string,
  intent?: IntentResult,
  repair?: RepairContext,
  signal?: AbortSignal,
) {
  const res = await llm(model, { ...sqlPrompt(schema, question, intent, repair), temperature: 0 }, signal);
  return { sql: extractSql(res.text), raw: res.text, ms: res.ms };
}

/* --------------------------------------------------------------- summarizer */

const cell = (v: SqlValue) => (v === null ? 'NULL' : v instanceof Uint8Array ? '<blob>' : String(v));

/** Renders a result as a compact pipe table for prompts. */
export function resultAsText(columns: string[], rows: SqlValue[][], limit = 25): string {
  if (columns.length === 0) return '(no columns)';
  const lines = [columns.join(' | '), ...rows.slice(0, limit).map((r) => r.map(cell).join(' | '))];
  if (rows.length === 0) lines.push('(no rows)');
  if (rows.length > limit) lines.push(`... ${rows.length - limit} more rows`);
  return lines.join('\n');
}

export function summaryPrompt(question: string, sql: string, result: QueryResult) {
  return {
    system: `You are the summary agent. Answer the user's question in plain English from the query result.
- One to three sentences. Lead with the direct answer.
- Use only numbers that appear in the result; do not invent or recompute figures.
- If the result is empty, say that no matching data was found.
- No preamble, no markdown headings, do not repeat the SQL.`,
    user: `Question: ${question}\n\nSQL:\n${sql}\n\nResult${result.truncated ? ' (truncated)' : ''}:\n${resultAsText(result.columns, result.rows)}`,
  };
}

export async function runSummaryAgent(llm: LlmCall, model: ModelRef, question: string, sql: string, result: QueryResult, signal?: AbortSignal) {
  const res = await llm(model, { ...summaryPrompt(question, sql, result), temperature: 0.2 }, signal);
  return { summary: res.text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim(), ms: res.ms };
}

/* -------------------------------------------------------------------- judge */

export interface JudgeVerdict {
  /** 0..1 */
  score: number;
  verdict: 'correct' | 'partial' | 'incorrect';
  reasoning: string;
}

export interface Candidate {
  sql?: string;
  result?: QueryResult;
  summary?: string;
  error?: string;
}

export function judgePrompt(item: GroundTruthItem, candidate: Candidate) {
  const gold = item.expected ? resultAsText(item.expected.columns, item.expected.rows) : '(none)';
  const got = candidate.result ? resultAsText(candidate.result.columns, candidate.result.rows) : '(no result)';
  return {
    system: `You are an impartial judge grading a Text-to-SQL system against a ground-truth answer.
Compare the candidate with the ground truth and score it from 0 to 10:
- 10: same answer as the ground truth (column names, row order and harmless extra columns do not matter) and the summary states it faithfully.
- 7-9: correct answer with a minor flaw (small rounding difference, an extra or missing label column, a slightly loose summary).
- 4-6: partly correct (some rows right, wrong filter on a subset, right approach with a wrong number).
- 1-3: mostly wrong, but related to the question.
- 0: wrong, empty when it should not be, failed to run, or the summary contradicts the data.
Judge the final answer, not the SQL style. Different SQL that returns the same answer is fully correct.
Reply with one JSON object only: {"score": <integer 0-10>, "verdict": "correct" | "partial" | "incorrect", "reasoning": "<one or two sentences>"}`,
    user: `Question: ${item.question}

Ground-truth SQL:
${item.sql}

Ground-truth result:
${gold}

Candidate SQL:
${candidate.sql ?? '(none)'}

Candidate result:
${got}

Candidate summary:
${candidate.summary ?? '(none)'}
${candidate.error ? `\nCandidate error: ${candidate.error}` : ''}`,
  };
}

export function parseJudge(text: string): JudgeVerdict | null {
  const parsed = extractJson<{ score?: unknown; verdict?: unknown; reasoning?: unknown }>(text);
  const raw = Number(parsed?.score);
  if (!parsed || !Number.isFinite(raw)) return null;
  // The prompt asks for an integer 0-10. A fractional value at or below 1
  // (e.g. 0.8) means the model normalised on its own, so keep it as is.
  const fractional = raw > 0 && raw < 1;
  const score = Math.min(Math.max(fractional ? raw : raw / 10, 0), 1);
  const verdicts = ['correct', 'partial', 'incorrect'] as const;
  const verdict = verdicts.includes(parsed.verdict as (typeof verdicts)[number])
    ? (parsed.verdict as JudgeVerdict['verdict'])
    : score >= 0.9
      ? 'correct'
      : score >= 0.4
        ? 'partial'
        : 'incorrect';
  return { score, verdict, reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning : '' };
}

export async function runJudgeAgent(llm: LlmCall, judge: ModelRef, item: GroundTruthItem, candidate: Candidate, signal?: AbortSignal) {
  const res = await llm(judge, { ...judgePrompt(item, candidate), temperature: 0 }, signal);
  const verdict = parseJudge(res.text);
  if (verdict) return { verdict, raw: res.text, ms: res.ms };
  // One retry with a reminder about the format before giving up.
  const retry = await llm(
    judge,
    { ...judgePrompt(item, candidate), user: `${judgePrompt(item, candidate).user}\n\nReply with the JSON object only.`, temperature: 0 },
    signal,
  );
  return {
    verdict: parseJudge(retry.text) ?? { score: 0, verdict: 'incorrect' as const, reasoning: 'The judge reply could not be parsed.' },
    raw: retry.text,
    ms: res.ms + retry.ms,
  };
}
