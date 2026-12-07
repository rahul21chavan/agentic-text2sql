import { useEffect, useMemo, useState } from 'react';
import type { Database } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import seedSql from './data/shop.sql?raw';
import { AskPanel } from './components/AskPanel';
import { BenchmarkPanel } from './components/BenchmarkPanel';
import { DatasetPanel } from './components/DatasetPanel';
import { HowItWorks } from './components/HowItWorks';
import { SettingsPanel } from './components/SettingsPanel';
import { usePersistent, useKeys } from './hooks';
import { loadSqlJs, openDatabase, schemaDdl } from './lib/db';
import { createProxyLlm } from './lib/llm';
import { DEFAULT_JUDGE, DEFAULT_MODEL } from './lib/models';
import type { ModelRef } from './lib/types';

type Tab = 'ask' | 'benchmark' | 'dataset' | 'how';
const TABS: [Tab, string][] = [
  ['ask', 'Ask'],
  ['benchmark', 'Benchmark'],
  ['dataset', 'Dataset'],
  ['how', 'How it works'],
];

export default function App() {
  const [db, setDb] = useState<Database | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(() => TABS.find(([id]) => id === location.hash.slice(1))?.[0] ?? 'ask');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { keys, setKey, remember, setRemember } = useKeys();
  const [model, setModel] = usePersistent<ModelRef>('agentic-text2sql:model', DEFAULT_MODEL);
  const [judge, setJudge] = usePersistent<ModelRef>('agentic-text2sql:judge', DEFAULT_JUDGE);

  useEffect(() => {
    loadSqlJs(wasmUrl)
      .then((SQL) => setDb(openDatabase(SQL, seedSql)))
      .catch((err) => setLoadError(String(err)));
  }, []);

  useEffect(() => {
    history.replaceState(null, '', `#${tab}`);
  }, [tab]);

  const schema = useMemo(() => (db ? schemaDdl(db) : ''), [db]);
  const llm = useMemo(() => createProxyLlm({ getKey: (p) => keys[p], minIntervalMs: { groq: 2100, gemini: 4200 } }), [keys]);
  const hasKey = (m: ModelRef) => Boolean(keys[m.provider]);

  return (
    <div className="app">
      <header>
        <div>
          <h1>Agentic Text2SQL</h1>
          <p className="tagline">Intent → SQL → validate → run → summarise, graded by an LLM judge. Free models, ranked by RMSE.</p>
        </div>
        <div className="row">
          <a className="button" href="https://github.com/rahul21chavan/agentic-text2sql" target="_blank" rel="noreferrer">
            GitHub
          </a>
          <button className={keys.groq || keys.gemini ? '' : 'primary'} onClick={() => setSettingsOpen(true)}>
            {keys.groq || keys.gemini ? 'Settings' : 'Add free API key'}
          </button>
        </div>
      </header>
      <nav className="tabs">
        {TABS.map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>
      <main>
        {loadError && <p className="error">Could not load SQLite: {loadError}</p>}
        {!db && !loadError && <p className="muted">Loading the sample database…</p>}
        {db && tab === 'ask' && (
          <AskPanel db={db} schema={schema} llm={llm} hasKey={hasKey} model={model} setModel={setModel} judge={judge} openSettings={() => setSettingsOpen(true)} />
        )}
        {db && tab === 'benchmark' && (
          <BenchmarkPanel db={db} schema={schema} llm={llm} hasKey={hasKey} judge={judge} setJudge={setJudge} openSettings={() => setSettingsOpen(true)} />
        )}
        {db && tab === 'dataset' && <DatasetPanel db={db} />}
        {tab === 'how' && <HowItWorks />}
      </main>
      <footer className="muted small">
        MIT licensed · Data is synthetic · Your key is used only for your own requests and is never stored on a server.
      </footer>
      {settingsOpen && <SettingsPanel keys={keys} setKey={setKey} remember={remember} setRemember={setRemember} onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
