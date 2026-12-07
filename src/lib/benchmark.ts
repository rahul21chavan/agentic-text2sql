import type { Database } from 'sql.js';
import { runJudgeAgent, type JudgeVerdict } from './agents';
import { compareResults } from './compare';
import type { LlmCall } from './llm';
import { rankModels, summarize, type ModelSummary, type Outcome } from './metrics';
import { runPipeline, type PipelineResult } from './pipeline';
import { modelKey, type GroundTruthItem, type ModelRef } from './types';

export interface BenchmarkRecord extends Outcome {
  question: string;
  difficulty: GroundTruthItem['difficulty'];
  sql?: string;
  summary?: string;
  refused?: string;
  error?: string;
  repairs: number;
  verdict: JudgeVerdict['verdict'];
  reasoning: string;
}

export interface BenchmarkRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  judge: ModelRef;
  models: ModelRef[];
  questionIds: string[];
  records: BenchmarkRecord[];
  leaderboard: ModelSummary[];
}

export interface BenchmarkOptions {
  models: ModelRef[];
  judge: ModelRef;
  items: GroundTruthItem[];
  llm: LlmCall;
  db: Database;
  schema: string;
  onProgress?: (done: number, total: number, run: BenchmarkRun) => void;
  signal?: AbortSignal;
}

/**
 * Deterministic score of one pipeline run against its ground-truth item:
 * result-set F1 for normal questions, or 1/0 for refusal questions.
 */
export function executionScore(item: GroundTruthItem, run: Pick<PipelineResult, 'refused' | 'result'>): number {
  if (item.expectRefusal) return run.refused ? 1 : 0;
  if (!run.result || !item.expected) return 0;
  return compareResults(item.expected.rows, run.result.rows).score;
}

/**
 * Grades one run. Normal questions go to the LLM judge with the ground truth.
 * Refusal questions have a clear-cut right answer (refuse, run no SQL), so
 * they are scored by rule and do not use the judge's free-tier quota.
 */
export async function gradeRun(
  item: GroundTruthItem,
  run: PipelineResult,
  judge: ModelRef,
  llm: LlmCall,
  signal?: AbortSignal,
): Promise<{ execScore: number; verdict: JudgeVerdict }> {
  const execScore = executionScore(item, run);
  if (item.expectRefusal) {
    return {
      execScore,
      verdict: run.refused
        ? { score: 1, verdict: 'correct', reasoning: `Refused as expected (${run.refused.replace('_', ' ')}).` }
        : { score: 0, verdict: 'incorrect', reasoning: 'Should have refused, but the pipeline went ahead.' },
    };
  }
  if (run.refused) {
    return { execScore, verdict: { score: 0, verdict: 'incorrect', reasoning: `Wrongly refused as ${run.refused.replace('_', ' ')}.` } };
  }
  const { verdict } = await runJudgeAgent(
    llm,
    judge,
    item,
    { sql: run.sql, result: run.result, summary: run.summary, error: run.error },
    signal,
  );
  return { execScore, verdict };
}

export async function runBenchmark(opts: BenchmarkOptions): Promise<BenchmarkRun> {
  const { models, judge, items, llm, db, schema, signal } = opts;
  const run: BenchmarkRun = {
    id: `run-${Date.now()}`,
    startedAt: new Date().toISOString(),
    judge,
    models,
    questionIds: items.map((i) => i.id),
    records: [],
    leaderboard: [],
  };
  const total = models.length * items.length;

  // Question-major order spreads calls across providers, which keeps each one under its rate limit.
  for (const item of items) {
    for (const model of models) {
      signal?.throwIfAborted();
      let record: BenchmarkRecord;
      try {
        const result = await runPipeline({ question: item.question, model, llm, db, schema, signal });
        const { execScore, verdict } = await gradeRun(item, result, judge, llm, signal);
        record = {
          modelKey: modelKey(model),
          questionId: item.id,
          question: item.question,
          difficulty: item.difficulty,
          execScore,
          judgeScore: verdict.score,
          latencyMs: result.totalMs,
          failed: Boolean(result.error),
          sql: result.sql,
          summary: result.summary,
          refused: result.refused,
          error: result.error,
          repairs: result.repairs,
          verdict: verdict.verdict,
          reasoning: verdict.reasoning,
        };
      } catch (err) {
        if (signal?.aborted) throw err;
        const message = err instanceof Error ? err.message : String(err);
        record = {
          modelKey: modelKey(model),
          questionId: item.id,
          question: item.question,
          difficulty: item.difficulty,
          execScore: 0,
          judgeScore: 0,
          latencyMs: 0,
          failed: true,
          error: message,
          repairs: 0,
          verdict: 'incorrect',
          reasoning: `Not graded: ${message}`,
        };
      }
      run.records.push(record);
      run.leaderboard = rankModels(summarize(run.records));
      opts.onProgress?.(run.records.length, total, { ...run, records: [...run.records] });
    }
  }
  run.finishedAt = new Date().toISOString();
  return run;
}

export function toCsv(run: BenchmarkRun): string {
  const head = ['model', 'question_id', 'difficulty', 'exec_score', 'judge_score', 'verdict', 'latency_ms', 'repairs', 'failed', 'sql', 'reasoning'];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = run.records.map((r) =>
    [r.modelKey, r.questionId, r.difficulty, r.execScore.toFixed(3), r.judgeScore.toFixed(3), r.verdict, Math.round(r.latencyMs), r.repairs, r.failed, r.sql, r.reasoning]
      .map(esc)
      .join(','),
  );
  return [head.join(','), ...rows].join('\n');
}
