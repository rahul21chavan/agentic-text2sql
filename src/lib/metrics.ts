/** Root mean squared error between predictions and targets. */
export function rmse(predicted: number[], target: number[] | number): number {
  if (predicted.length === 0) return NaN;
  const t = (i: number) => (typeof target === 'number' ? target : target[i]);
  const sum = predicted.reduce((s, p, i) => s + (p - t(i)) ** 2, 0);
  return Math.sqrt(sum / predicted.length);
}

export function mean(values: number[]): number {
  return values.length === 0 ? NaN : values.reduce((s, v) => s + v, 0) / values.length;
}

export interface Outcome {
  modelKey: string;
  questionId: string;
  /** Deterministic result match with the ground truth, 0..1. */
  execScore: number;
  /** LLM-as-judge score, 0..1. */
  judgeScore: number;
  latencyMs: number;
  failed: boolean;
}

export interface ModelSummary {
  modelKey: string;
  questions: number;
  /** RMSE of judge scores against the ground-truth target of 1.0. Lower is better; this ranks the leaderboard. */
  rmseJudge: number;
  /** RMSE of execution-match scores against 1.0. */
  rmseExec: number;
  /** Share of questions whose result exactly matched the ground truth (execScore === 1). */
  execAccuracy: number;
  meanJudge: number;
  /** RMSE between the judge's scores and the execution scores: how far the judge strays from the deterministic check. */
  judgeAgreementRmse: number;
  avgLatencyMs: number;
  failures: number;
}

export function summarize(outcomes: Outcome[]): ModelSummary[] {
  const byModel = new Map<string, Outcome[]>();
  for (const o of outcomes) byModel.set(o.modelKey, [...(byModel.get(o.modelKey) ?? []), o]);
  return [...byModel.entries()].map(([key, list]) => {
    const judge = list.map((o) => o.judgeScore);
    const exec = list.map((o) => o.execScore);
    return {
      modelKey: key,
      questions: list.length,
      rmseJudge: rmse(judge, 1),
      rmseExec: rmse(exec, 1),
      execAccuracy: mean(exec.map((e) => (e === 1 ? 1 : 0))),
      meanJudge: mean(judge),
      judgeAgreementRmse: rmse(judge, exec),
      avgLatencyMs: mean(list.map((o) => o.latencyMs)),
      failures: list.filter((o) => o.failed).length,
    };
  });
}

/** Lowest judge RMSE first; ties go to the lower execution RMSE, then the faster model. */
export function rankModels(summaries: ModelSummary[]): ModelSummary[] {
  return [...summaries].sort(
    (a, b) => a.rmseJudge - b.rmseJudge || a.rmseExec - b.rmseExec || a.avgLatencyMs - b.avgLatencyMs,
  );
}
