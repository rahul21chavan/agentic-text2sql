import { useMemo, useRef, useState } from 'react';
import type { Database } from 'sql.js';
import { runJudgeAgent, type JudgeVerdict } from '../lib/agents';
import { compareResults } from '../lib/compare';
import { GROUND_TRUTH } from '../lib/dataset';
import { executeQuery } from '../lib/db';
import type { LlmCall } from '../lib/llm';
import { runPipeline, type PipelineResult, type StepTrace } from '../lib/pipeline';
import type { ModelRef, QueryResult } from '../lib/types';
import { validateSql } from '../lib/validator';
import { ModelSelect, ResultTable, ScorePill, Trace } from './common';

interface Props {
  db: Database;
  schema: string;
  llm: LlmCall;
  hasKey: (m: ModelRef) => boolean;
  model: ModelRef;
  setModel: (m: ModelRef) => void;
  judge: ModelRef;
  openSettings: () => void;
}

const EXAMPLES = ['q03', 'q08', 'q14', 'q17', 'q22', 's01'].map((id) => GROUND_TRUTH.find((g) => g.id === id)!);

export function AskPanel({ db, schema, llm, hasKey, model, setModel, judge, openSettings }: Props) {
  const [mode, setMode] = useState<'agents' | 'sql'>('agents');
  const [question, setQuestion] = useState(EXAMPLES[1].question);
  const [sqlText, setSqlText] = useState(EXAMPLES[1].sql ?? '');
  const [steps, setSteps] = useState<StepTrace[]>([]);
  const [run, setRun] = useState<PipelineResult | null>(null);
  const [sqlRun, setSqlRun] = useState<{ result?: QueryResult; error?: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [verdict, setVerdict] = useState<JudgeVerdict | 'loading' | { error: string } | null>(null);
  const abort = useRef<AbortController | null>(null);

  const gold = useMemo(() => GROUND_TRUTH.find((g) => g.question.trim().toLowerCase() === (run?.question ?? '').trim().toLowerCase()), [run]);
  const exec = gold?.expected && run?.result ? compareResults(gold.expected.rows, run.result.rows) : null;

  async function ask() {
    if (!question.trim()) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setSteps([]);
    setRun(null);
    setVerdict(null);
    try {
      const result = await runPipeline({ question, model, llm, db, schema, onStep: (_s, all) => setSteps(all), signal: controller.signal });
      setRun(result);
      setSteps(result.steps);
    } catch (err) {
      if (!controller.signal.aborted) setRun({ question, model, repairs: 0, steps, totalMs: 0, error: String(err) });
    } finally {
      setRunning(false);
    }
  }

  async function askJudge() {
    if (!gold || !run) return;
    setVerdict('loading');
    try {
      const { verdict } = await runJudgeAgent(llm, judge, gold, { sql: run.sql, result: run.result, summary: run.summary, error: run.error });
      setVerdict(verdict);
    } catch (err) {
      setVerdict({ error: err instanceof Error ? err.message : String(err) });
    }
  }

  function runSql() {
    const check = validateSql(db, sqlText);
    if (!check.ok) return setSqlRun({ error: `${check.stage === 'safety' ? 'Blocked by safety check' : 'Syntax error'}: ${check.message}` });
    try {
      setSqlRun({ result: executeQuery(db, check.sql) });
    } catch (err) {
      setSqlRun({ error: String(err) });
    }
  }

  return (
    <section className="panel">
      <div className="tabs small">
        <button className={mode === 'agents' ? 'active' : ''} onClick={() => setMode('agents')}>
          Ask the agents
        </button>
        <button className={mode === 'sql' ? 'active' : ''} onClick={() => setMode('sql')}>
          SQL console (no key needed)
        </button>
      </div>

      {mode === 'agents' ? (
        <>
          <div className="ask-row">
            <textarea
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void ask();
                }
              }}
              placeholder="Ask a question about the shop's data…"
              aria-label="Question"
            />
            <div className="ask-controls">
              <ModelSelect value={model} onChange={setModel} />
              {running ? (
                <button onClick={() => abort.current?.abort()}>Stop</button>
              ) : (
                <button className="primary" onClick={ask} disabled={!hasKey(model)}>
                  Run agents
                </button>
              )}
            </div>
          </div>
          {!hasKey(model) && (
            <p className="notice">
              Add a free {model.provider === 'groq' ? 'Groq' : 'Gemini'} key in <button className="link" onClick={openSettings}>Settings</button> to run
              the agents, or try the SQL console, which needs no key.
            </p>
          )}
          <div className="chips">
            {EXAMPLES.map((g) => (
              <button key={g.id} className="chip" onClick={() => setQuestion(g.question)}>
                {g.question}
              </button>
            ))}
          </div>

          {(steps.length > 0 || running) && (
            <div className="grid-2">
              <div>
                <h3>Agent trace</h3>
                <Trace steps={steps} running={running} />
              </div>
              <div>
                {run?.summary && (
                  <>
                    <h3>Answer</h3>
                    <p className="summary">{run.summary}</p>
                  </>
                )}
                {run?.refused && (
                  <p className="notice">
                    {run.refused === 'unsafe'
                      ? 'Refused: this assistant only reads data and never changes it.'
                      : 'Out of scope: the shop database has no data to answer this.'}
                  </p>
                )}
                {run?.error && <p className="error">{run.error}</p>}
                {run?.result && (
                  <>
                    <h3>Result</h3>
                    <ResultTable result={run.result} />
                  </>
                )}
                {gold && run && !running && (
                  <div className="gt-box">
                    <h3>Ground-truth check</h3>
                    {exec && (
                      <p>
                        Execution match <ScorePill score={exec.score} /> <span className="muted small">(row-level F1 vs the expected answer)</span>
                      </p>
                    )}
                    {gold.expected && (
                      <details>
                        <summary>Expected answer and gold SQL</summary>
                        <pre className="code">{gold.sql}</pre>
                        <ResultTable result={gold.expected} />
                      </details>
                    )}
                    {!gold.expectRefusal &&
                      (verdict === null ? (
                        <button onClick={askJudge} disabled={!hasKey(judge)}>
                          Ask the LLM judge
                        </button>
                      ) : verdict === 'loading' ? (
                        <p className="muted">Judging…</p>
                      ) : 'error' in verdict ? (
                        <p className="error">{verdict.error}</p>
                      ) : (
                        <p>
                          Judge <ScorePill score={verdict.score} /> <strong>{verdict.verdict}</strong>. {verdict.reasoning}
                        </p>
                      ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="muted">
            Runs your SQL through the same validator and read-only executor the agents use. Pick a ground-truth question to load its gold SQL.
          </p>
          <textarea className="mono" rows={6} value={sqlText} onChange={(e) => setSqlText(e.target.value)} aria-label="SQL" spellCheck={false} />
          <div className="row">
            <button className="primary" onClick={runSql}>
              Validate and run
            </button>
            <button onClick={() => setSqlText('DELETE FROM orders WHERE status = \'cancelled\'')}>Try an unsafe query</button>
          </div>
          <div className="chips">
            {GROUND_TRUTH.filter((g) => g.sql).slice(0, 12).map((g) => (
              <button key={g.id} className="chip" onClick={() => setSqlText(g.sql!)}>
                {g.question}
              </button>
            ))}
          </div>
          {sqlRun?.error && <p className="error">{sqlRun.error}</p>}
          {sqlRun?.result && <ResultTable result={sqlRun.result} />}
        </>
      )}
    </section>
  );
}
