import type { Database } from 'sql.js';
import { runIntentAgent, runSqlAgent, runSummaryAgent, type IntentResult } from './agents';
import { executeQuery } from './db';
import type { LlmCall } from './llm';
import type { ModelRef, QueryResult, Refusal } from './types';
import { validateSql } from './validator';

export type AgentName = 'intent' | 'generator' | 'validator' | 'executor' | 'summarizer' | 'judge';

export interface StepTrace {
  agent: AgentName;
  status: 'ok' | 'error' | 'blocked' | 'skipped';
  title: string;
  detail?: string;
  /** SQL or raw model output shown in the trace. */
  code?: string;
  ms: number;
}

export interface PipelineResult {
  question: string;
  model: ModelRef;
  intent?: IntentResult;
  sql?: string;
  result?: QueryResult;
  summary?: string;
  refused?: Refusal;
  error?: string;
  repairs: number;
  steps: StepTrace[];
  totalMs: number;
}

export interface PipelineOptions {
  question: string;
  model: ModelRef;
  llm: LlmCall;
  db: Database;
  schema: string;
  /** How many times the generator may fix a query the validator rejected. */
  maxRepairs?: number;
  onStep?: (step: StepTrace, all: StepTrace[]) => void;
  signal?: AbortSignal;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The agent pipeline: intent -> SQL generator <-> validator (self-repair loop)
 * -> executor -> summarizer. Every step is recorded in a trace so the UI can
 * show what each agent did and how long it took.
 */
export async function runPipeline(opts: PipelineOptions): Promise<PipelineResult> {
  const { question, model, llm, db, schema, signal } = opts;
  const maxRepairs = opts.maxRepairs ?? 2;
  const started = performance.now();
  const steps: StepTrace[] = [];
  const out: PipelineResult = { question, model, repairs: 0, steps, totalMs: 0 };
  const record = (step: StepTrace) => {
    steps.push(step);
    opts.onStep?.(step, [...steps]);
  };
  const finish = () => ({ ...out, totalMs: performance.now() - started });

  // 1. Intent
  try {
    const intent = await runIntentAgent(llm, model, schema, question, signal);
    out.intent = intent.result;
    const refuse = intent.result.intent === 'unsafe' || intent.result.intent === 'out_of_scope';
    record({
      agent: 'intent',
      status: refuse ? 'blocked' : 'ok',
      title: `Intent: ${intent.result.intent.replace('_', ' ')}${intent.llm ? '' : ' (rule)'}`,
      detail: [intent.result.reason, intent.result.tables.length ? `Tables: ${intent.result.tables.join(', ')}` : '']
        .filter(Boolean)
        .join(' '),
      ms: intent.ms,
    });
    if (refuse) {
      out.refused = intent.result.intent as Refusal;
      return finish();
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    record({ agent: 'intent', status: 'error', title: 'Intent agent failed', detail: errorText(err), ms: 0 });
    out.error = errorText(err);
    return finish();
  }

  // 2 + 3. Generate, validate, and repair until valid or out of attempts.
  let repair: { sql: string; error: string } | undefined;
  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    let sql: string;
    try {
      const gen = await runSqlAgent(llm, model, schema, question, out.intent, repair, signal);
      sql = gen.sql;
      record({
        agent: 'generator',
        status: 'ok',
        title: attempt === 0 ? 'Generated SQL' : `Repaired SQL (attempt ${attempt + 1})`,
        code: sql,
        ms: gen.ms,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      record({ agent: 'generator', status: 'error', title: 'SQL generator failed', detail: errorText(err), ms: 0 });
      out.error = errorText(err);
      return finish();
    }

    const t = performance.now();
    const check = validateSql(db, sql);
    if (check.ok) {
      record({ agent: 'validator', status: 'ok', title: 'Validated: read-only, single statement, compiles', ms: performance.now() - t });
      out.sql = check.sql;
      break;
    }
    out.repairs = attempt + 1;
    const last = attempt === maxRepairs;
    record({
      agent: 'validator',
      status: check.stage === 'safety' ? 'blocked' : 'error',
      title: `${check.stage === 'safety' ? 'Safety' : 'Syntax'} check failed${last ? '' : ', asking the generator to fix it'}`,
      detail: check.message,
      ms: performance.now() - t,
    });
    if (last) {
      out.error = `Validation failed: ${check.message}`;
      out.sql = sql;
      out.repairs = maxRepairs;
      return finish();
    }
    repair = { sql, error: check.message };
  }

  // 4. Execute
  try {
    out.result = executeQuery(db, out.sql!);
    record({
      agent: 'executor',
      status: 'ok',
      title: `Executed: ${out.result.rows.length} row${out.result.rows.length === 1 ? '' : 's'}${out.result.truncated ? ' (truncated)' : ''}`,
      ms: out.result.ms,
    });
  } catch (err) {
    record({ agent: 'executor', status: 'error', title: 'Execution failed', detail: errorText(err), ms: 0 });
    out.error = errorText(err);
    return finish();
  }

  // 5. Summarize
  try {
    const s = await runSummaryAgent(llm, model, question, out.sql!, out.result, signal);
    out.summary = s.summary;
    record({ agent: 'summarizer', status: 'ok', title: 'Summary written', detail: s.summary, ms: s.ms });
  } catch (err) {
    if (signal?.aborted) throw err;
    record({ agent: 'summarizer', status: 'error', title: 'Summary agent failed', detail: errorText(err), ms: 0 });
  }
  return finish();
}
