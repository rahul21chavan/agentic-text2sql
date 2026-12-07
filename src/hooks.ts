import { useCallback, useEffect, useState } from 'react';
import type { Provider } from './lib/types';

export type Keys = Partial<Record<Provider, string>>;

const KEY_STORE = 'agentic-text2sql:keys';
const REMEMBER = 'agentic-text2sql:remember';

/**
 * API keys live in session storage (cleared when the tab closes) unless the
 * user ticks "remember", which moves them to local storage on this device.
 */
export function useKeys() {
  const [remember, setRemember] = useState(() => localStorage.getItem(REMEMBER) === '1');
  const [keys, setKeys] = useState<Keys>(() => {
    const raw = (localStorage.getItem(REMEMBER) === '1' ? localStorage : sessionStorage).getItem(KEY_STORE);
    try {
      return raw ? (JSON.parse(raw) as Keys) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    const store = remember ? localStorage : sessionStorage;
    const other = remember ? sessionStorage : localStorage;
    store.setItem(KEY_STORE, JSON.stringify(keys));
    other.removeItem(KEY_STORE);
    localStorage.setItem(REMEMBER, remember ? '1' : '0');
  }, [keys, remember]);

  const setKey = useCallback((p: Provider, v: string) => setKeys((k) => ({ ...k, [p]: v.trim() || undefined })), []);
  return { keys, setKey, remember, setRemember };
}

/** JSON value persisted in local storage. */
export function usePersistent<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      if (value === null || value === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage full or blocked: keep the value in memory only.
    }
  }, [key, value]);
  return [value, setValue] as const;
}
