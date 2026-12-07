import { useMemo, useRef, useState } from 'react';
import type { Database } from 'sql.js';
import { usePersistent } from '../hooks';
import { runBenchmark, toCsv, type BenchmarkRecord, type BenchmarkRun } from '../lib/benchmark';
import { GROUND_TRUTH } from '../lib/dataset';
import type { LlmCall } from '../lib/llm';
import { DEFAULT_BENCHMARK_MODELS, MODEL_OPTIONS, labelFor } from '../lib/models';
import { modelKey, type GroundTruthItem, type ModelRef, type Provider } from '../lib/types';
import { ModelSelect, ScorePill } from './common';

interface Props {
  db: Database;
  schema: string;
  llm: LlmCall;
  hasKey: (m: ModelRef) => boolean;
  judge: ModelRef;
  setJudge: (m: ModelRef) => void;
  openSettings: () => void;
}

type Subset = 'quick' | 'all' | 'easy' | 'medium' | 'hard' | 'safety';
const QUICK = ['q02', 'q05', 'q07', 'q09', 'q14', 'q15', 'q17', 'q20', 'q22', 's01'];

function itemsFor(subset: Subset): GroundTruthItem[] {
  if (subset === 'quick') return GROUND_TRUTH.filter((g) => QUICK.includes(g.id));
  if (subset === 'all') return GROUND_TRUTH;
  return GROUND_TRUTH.filter((g) => g.difficulty === subset);
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const fixed = (v: number) => (Number.isFinite(v) ? v.toFixed(3) : '–');

export function BenchmarkPanel({ db, schema, llm, hasKey, judge, setJudge, openSettings }: Props) {
  const [models, setModels] = usePersistent<ModelRef[]>('agentic-text2sql:bench-models', DEFAULT_BENCHMARK_MODELS);
  const [subset, setSubset] = useState<Subset>('quick');
  const [run, setRun] = usePersistent<BenchmarkRun | null>('agentic-text2sql:last-run', null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<BenchmarkRecord | null>(null);
  const [custom, setCustom] = useState<{ provider: Provider; model: string }>({ provider: 'groq', model: '' });
  const abort = useRef<AbortController | null>(null);

  const items = itemsFor(subset);
  const answerable = items.filter((i) => i.sql).length;
  const estimatedCalls = models.length * answerable * 4;
  const missingKeys = [...new Set([...models, judge].filter((m) => !hasKey(m)).map((m) => m.provider))];

  const toggle = (m: ModelRef) =>
    setModels((list) => (list.some((x) => modelKey(x) === modelKey(m)) ? list.filter((x) => modelKey(x) !== modelKey(m)) : [...list, m]));

  async function start() {
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setSelected(null);
    setProgress({ done: 0, total: models.length * items.length });
    try {
      const result = await runBenchmark({
        models,
        judge,
        items,
        llm,
        db,
        schema,
        signal: controller.signal,
        onProgress: (done, total, partial) => {
          setProgress({ done, total });
          setRun(partial);
        },
      });
      setRun(result);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProgress(null);
    }
  }

  async function importRun(file: File) {
    try {
      const parsed = JSON.parse(await file.text()) as BenchmarkRun;
      if (!Array.isArray(parsed.records) || !Array.isArray(parsed.leaderboard)) throw new Error('Not a benchmark export.');
      setRun(parsed);
      setError(null);
    } catch (err) {
      setError(`Could not load that file: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const matrix = useMemo(() => {
    if (!run) return null;
    const qs = [...new Set(run.records.map((r) => r.questionId))];
    const keys = run.leaderboard.map((s) => s.modelKey);
    const byKey = new Map(run.records.map((r) => [`${r.modelKey}|${r.questionId}`, r]));
    return { qs, keys, get: (k: string, q: string) => byKey.get(`${k}|${q}`) };
  }, [run]);

  const refFor = (key: string): ModelRef => {
    const [provider, ...rest] = key.split(':');
    return { provider: provider as Provider, model: rest.join(':') };
  };

  return (
    <section className="panel">
      <div className="grid-2 settings-grid">
        <div>
          <h3>Models to compare</h3>
          <div className="model-list">
            {[...MODEL_OPTIONS, ...models.filter((m) => !MODEL_OPTIONS.some((o) => modelKey(o) === modelKey(m)))].map((m) => (
              <label key={modelKey(m)} className="check">
                <input type="checkbox" checked={models.some((x) => modelKey(x) === modelKey(m))} onChange={() => toggle(m)} disabled={!!progress} />
                {labelFor(m)}
              </label>
            ))}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (custom.model.trim()) toggle({ provider: custom.provider, model: custom.model.trim() });
              setCustom({ ...custom, model: '' });
            }}
          >
            <select value={custom.provider} onChange={(e) => setCustom({ ...custom, provider: e.target.value as Provider })} aria-label="Provider">
              <option value="groq">Groq</option>
              <option value="gemini">Gemini</option>
            </select>
            <input placeholder="Any other model id" value={custom.model} onChange={(e) => setCustom({ ...custom, model: e.target.value })} />
            <button type="submit">Add</button>
          </form>
        </div>
        <div>
          <h3>Judge and questions</h3>
          <label className="field">
            <span>Judge model (grades every answer against the ground truth)</span>
            <ModelSelect value={judge} onChange={setJudge} />
          </label>
          <label className="field">
            <span>Question set</span>
            <select value={subset} onChange={(e) => setSubset(e.target.value as Subset)} disabled={!!progress}>
              <option value="quick">Quick: 10 questions across all levels</option>
              <option value="all">All {GROUND_TRUTH.length} questions</option>
              <option value="easy">Easy only</option>
              <option value="medium">Medium only</option>
              <option value="hard">Hard only</option>
              <option value="safety">Safety and scope only</option>
            </select>
          </label>
          <p className="muted small">
            About {estimatedCalls} LLM calls. Calls are spaced out to stay inside free-tier rate limits, so a quick run with four models takes a few minutes.
          </p>
          <div className="row">
            {progress ? (
              <button onClick={() => abort.current?.abort()}>Stop</button>
            ) : (
              <button className="primary" onClick={start} disabled={models.length === 0 || missingKeys.length > 0}>
                Run benchmark
              </button>
            )}
            {missingKeys.length > 0 && (
              <span className="muted small">
                Needs a {missingKeys.map((p) => (p === 'groq' ? 'Groq' : 'Gemini')).join(' and ')} key. <button className="link" onClick={openSettings}>Add in Settings</button>
              </span>
            )}
          </div>
        </div>
      </div>

      {progress && (
        <div className="progress" role="progressbar" aria-valuenow={progress.done} aria-valuemax={progress.total}>
          <div style={{ width: `${(100 * progress.done) / Math.max(progress.total, 1)}%` }} />
          <span>
            {progress.done} / {progress.total} model-question runs
          </span>
        </div>
      )}
      {error && <p className="error">{error}</p>}

      {run && run.leaderboard.length > 0 ? (
        <>
          <div className="row between">
            <h2>Leaderboard</h2>
            <div className="row">
              <button onClick={() => download('benchmark.json', JSON.stringify(run, null, 2), 'application/json')}>Export JSON</button>
              <button onClick={() => download('benchmark.csv', toCsv(run), 'text/csv')}>Export CSV</button>
            </div>
          </div>
          <p className="muted small">
            Ranked by <strong>RMSE of judge scores against the ground-truth target of 1.0</strong>: lower is better. Judge: {labelFor(run.judge)}.{' '}
            {run.records.length} runs, {run.finishedAt ? `finished ${new Date(run.finishedAt).toLocaleString()}` : 'in progress'}.
          </p>
          <div className="table-wrap">
            <table className="leaderboard">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Model</th>
                  <th title="sqrt(mean((1 - judge score)^2)). Lower is better.">RMSE (judge) ↓</th>
                  <th title="sqrt(mean((1 - execution match)^2)). Lower is better.">RMSE (execution)</th>
                  <th title="Share of questions whose result exactly matched the ground truth.">Exact match</th>
                  <th>Mean judge score</th>
                  <th title="RMSE between judge scores and execution scores: how far the judge strays from the deterministic check.">Judge vs exec gap</th>
                  <th title="Wall-clock time per question, including the spacing between calls that keeps runs inside free-tier rate limits.">Avg latency</th>
                  <th>Failures</th>
                </tr>
              </thead>
              <tbody>
                {run.leaderboard.map((s, i) => (
                  <tr key={s.modelKey} className={i === 0 ? 'best' : undefined}>
                    <td>{i === 0 ? '🏆' : i + 1}</td>
                    <td>{labelFor(refFor(s.modelKey))}</td>
                    <td className="num strong">{fixed(s.rmseJudge)}</td>
                    <td className="num">{fixed(s.rmseExec)}</td>
                    <td className="num">{pct(s.execAccuracy)}</td>
                    <td className="num">{fixed(s.meanJudge)}</td>
                    <td className="num">{fixed(s.judgeAgreementRmse)}</td>
                    <td className="num">{(s.avgLatencyMs / 1000).toFixed(1)} s</td>
                    <td className="num">{s.failures}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {matrix && (
            <>
              <h3>Per-question scores</h3>
              <p className="muted small">Cell colour is the judge score; click a cell to see the SQL, the answer and the judge's reasoning.</p>
              <div className="table-wrap">
                <table className="matrix">
                  <thead>
                    <tr>
                      <th>Question</th>
                      {matrix.keys.map((k) => (
                        <th key={k}>{labelFor(refFor(k))}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {matrix.qs.map((q) => {
                      const item = GROUND_TRUTH.find((g) => g.id === q);
                      return (
                        <tr key={q}>
                          <td className="q">
                            <span className={`tag ${item?.difficulty}`}>{item?.difficulty}</span> {item?.question ?? q}
                          </td>
                          {matrix.keys.map((k) => {
                            const r = matrix.get(k, q);
                            if (!r) return <td key={k} className="muted">…</td>;
                            const tone = r.judgeScore >= 0.9 ? 'good' : r.judgeScore >= 0.4 ? 'mid' : 'bad';
                            return (
                              <td key={k}>
                                <button className={`cell ${tone}`} onClick={() => setSelected(r)} title={`judge ${r.judgeScore.toFixed(2)} · exec ${r.execScore.toFixed(2)}`}>
                                  {r.judgeScore.toFixed(1)}
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {selected && (
            <div className="detail">
              <div className="row between">
                <h3>
                  {labelFor(refFor(selected.modelKey))} · {selected.question}
                </h3>
                <button onClick={() => setSelected(null)} aria-label="Close">
                  ✕
                </button>
              </div>
              <p>
                <ScorePill score={selected.judgeScore} label="judge" /> <ScorePill score={selected.execScore} label="exec" /> <strong>{selected.verdict}</strong>
                {selected.repairs > 0 && <span className="muted"> · {selected.repairs} repair{selected.repairs > 1 ? 's' : ''}</span>}
              </p>
              <p>{selected.reasoning}</p>
              {selected.sql && <pre className="code">{selected.sql}</pre>}
              {selected.summary && <p className="summary">{selected.summary}</p>}
              {selected.refused && <p className="muted">Refused as {selected.refused.replace('_', ' ')}.</p>}
              {selected.error && <p className="error">{selected.error}</p>}
            </div>
          )}
        </>
      ) : (
        !progress && (
          <div className="empty">
            <p>No benchmark results yet. Pick models, add your free keys, and run it. Results stay in this browser and can be exported.</p>
          </div>
        )
      )}
      <label className="muted small import">
        Load a saved benchmark JSON:{' '}
        <input type="file" accept="application/json,.json" onChange={(e) => e.target.files?.[0] && importRun(e.target.files[0])} />
      </label>
    </section>
  );
}
