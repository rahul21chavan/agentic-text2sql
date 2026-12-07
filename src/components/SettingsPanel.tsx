import type { Keys } from '../hooks';
import type { Provider } from '../lib/types';

interface Props {
  keys: Keys;
  setKey: (p: Provider, v: string) => void;
  remember: boolean;
  setRemember: (v: boolean) => void;
  onClose: () => void;
}

export function SettingsPanel({ keys, setKey, remember, setRemember, onClose }: Props) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="settings-title">API keys (free)</h2>
        <p className="muted">
          Bring your own free key. It is sent with each request to a stateless proxy that forwards it to the provider and stores nothing.
        </p>
        <label className="field">
          <span>
            Groq key · <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">get one free</a>
          </span>
          <input type="password" autoComplete="off" placeholder="gsk_…" value={keys.groq ?? ''} onChange={(e) => setKey('groq', e.target.value)} />
        </label>
        <label className="field">
          <span>
            Google Gemini key · <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">get one free</a>
          </span>
          <input type="password" autoComplete="off" placeholder="AIza…" value={keys.gemini ?? ''} onChange={(e) => setKey('gemini', e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember keys on this device
          (otherwise they are cleared when the tab closes)
        </label>
        <div className="row end">
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
