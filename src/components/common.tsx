import type { ModelRef, QueryResult, SqlValue } from '../lib/types';
import { MODEL_OPTIONS, labelFor } from '../lib/models';
import type { StepTrace } from '../lib/pipeline';

const fmt = (v: SqlValue) => {
  if (v === null) return <span className="muted">NULL</span>;
  if (v instanceof Uint8Array) return <span className="muted">blob</span>;
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return v;
};

export function ResultTable({ result, max = 100 }: { result: Pick<QueryResult, 'columns' | 'rows'> & { truncated?: boolean }; max?: number }) {
  if (result.columns.length === 0) return <p className="muted">No columns returned.</p>;
  return (
    <div className="table-wrap">
      <table className="result">
        <thead>
          <tr>
            {result.columns.map((c, i) => (
              <th key={i}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.slice(0, max).map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j} className={typeof v === 'number' ? 'num' : undefined}>
                  {fmt(v)}
                </td>
              ))}
            </tr>
          ))}
          {result.rows.length === 0 && (
            <tr>
              <td colSpan={result.columns.length} className="muted">
                No rows.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {(result.rows.length > max || result.truncated) && <p className="muted small">Showing the first {Math.min(max, result.rows.length)} rows.</p>}
    </div>
  );
}

const AGENT_LABEL: Record<StepTrace['agent'], string> = {
  intent: 'Intent agent',
  generator: 'SQL generator',
  validator: 'Validator',
  executor: 'Executor',
  summarizer: 'Summary agent',
  judge: 'Judge',
};

export function Trace({ steps, running }: { steps: StepTrace[]; running?: boolean }) {
  return (
    <ol className="trace">
      {steps.map((s, i) => (
        <li key={i} className={`step ${s.status}`}>
          <div className="step-head">
            <span className="agent">{AGENT_LABEL[s.agent]}</span>
            <span className="step-title">{s.title}</span>
            <span className="ms">{s.ms >= 1 ? `${Math.round(s.ms).toLocaleString()} ms` : ''}</span>
          </div>
          {s.detail && <p className="step-detail">{s.detail}</p>}
          {s.code && <pre className="code">{s.code}</pre>}
        </li>
      ))}
      {running && (
        <li className="step pending">
          <div className="step-head">
            <span className="spinner" aria-hidden /> Working…
          </div>
        </li>
      )}
    </ol>
  );
}

export function ModelSelect({ value, onChange, id }: { value: ModelRef; onChange: (m: ModelRef) => void; id?: string }) {
  const key = `${value.provider}|${value.model}`;
  const known = MODEL_OPTIONS.some((o) => o.provider === value.provider && o.model === value.model);
  return (
    <select
      id={id}
      value={key}
      onChange={(e) => {
        const [provider, model] = e.target.value.split('|');
        onChange({ provider: provider as ModelRef['provider'], model });
      }}
    >
      {!known && <option value={key}>{labelFor(value)}</option>}
      <optgroup label="Groq (free tier)">
        {MODEL_OPTIONS.filter((o) => o.provider === 'groq').map((o) => (
          <option key={o.model} value={`groq|${o.model}`}>
            {o.label}
          </option>
        ))}
      </optgroup>
      <optgroup label="Google Gemini (free tier)">
        {MODEL_OPTIONS.filter((o) => o.provider === 'gemini').map((o) => (
          <option key={o.model} value={`gemini|${o.model}`}>
            {o.label}
          </option>
        ))}
      </optgroup>
    </select>
  );
}

export function ScorePill({ score, label }: { score: number; label?: string }) {
  const tone = score >= 0.9 ? 'good' : score >= 0.4 ? 'mid' : 'bad';
  return (
    <span className={`pill ${tone}`}>
      {label ? `${label} ` : ''}
      {score.toFixed(2)}
    </span>
  );
}
