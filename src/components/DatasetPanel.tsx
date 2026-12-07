import type { Database } from 'sql.js';
import { useMemo } from 'react';
import { BUSINESS_RULES } from '../lib/businessRules';
import { GROUND_TRUTH } from '../lib/dataset';
import { listTables } from '../lib/db';
import { ResultTable } from './common';

export function DatasetPanel({ db }: { db: Database }) {
  const tables = useMemo(() => listTables(db), [db]);
  return (
    <section className="panel">
      <h2>Sample database: Trailhead Outfitters</h2>
      <p className="muted">
        A synthetic outdoor-gear shop generated from a fixed seed, loaded into SQLite in your browser with sql.js. It is read-only: the connection runs
        with <code>PRAGMA query_only</code> on, so even a query that got past the validator could not change it.
      </p>
      <div className="cards">
        {tables.map((t) => (
          <div key={t.name} className="card">
            <h4>
              {t.name} <span className="muted small">{t.rows.toLocaleString()} rows</span>
            </h4>
            <ul className="cols">
              {t.columns.map((c) => (
                <li key={c.name}>
                  <code>{c.name}</code> <span className="muted small">{c.type.toLowerCase()}{c.pk ? ' · pk' : ''}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <details>
        <summary>Business definitions given to the agents</summary>
        <pre className="code wrap">{BUSINESS_RULES}</pre>
      </details>

      <h2>Ground truth ({GROUND_TRUTH.length} questions)</h2>
      <p className="muted">
        Each question has gold SQL and the expected answer from running it. Safety items expect the pipeline to refuse. A unit test re-runs every gold
        query in CI to make sure the stored answers are still right.
      </p>
      <div className="gt-list">
        {GROUND_TRUTH.map((g) => (
          <details key={g.id}>
            <summary>
              <span className={`tag ${g.difficulty}`}>{g.difficulty}</span> <span className="muted">{g.id}</span> {g.question}
            </summary>
            {g.sql ? (
              <>
                <pre className="code">{g.sql}</pre>
                {g.expected && <ResultTable result={g.expected} max={20} />}
              </>
            ) : (
              <p>Expected behaviour: refuse ({g.expectRefusal?.replace('_', ' ')}). No SQL should run.</p>
            )}
          </details>
        ))}
      </div>
    </section>
  );
}
