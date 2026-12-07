import type { Database } from 'sql.js';

export type ValidationResult = { ok: true; sql: string } | { ok: false; stage: 'safety' | 'syntax'; message: string };

const FORBIDDEN = [
  'INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE', 'ATTACH', 'DETACH', 'PRAGMA', 'VACUUM',
  'REINDEX', 'TRUNCATE', 'GRANT', 'REVOKE', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'UPSERT',
];
const FORBIDDEN_RE = new RegExp(`\\b(${FORBIDDEN.join('|')})\\b`, 'i');
const FORBIDDEN_FUNCTIONS = /\b(load_extension|readfile|writefile|edit|fts3_tokenizer)\s*\(/i;

/**
 * Pulls the SQL out of a model reply: prefers a ```sql fenced block, drops
 * reasoning tags, and removes a trailing semicolon.
 */
export function extractSql(text: string): string {
  const withoutThinking = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const fenced = /```(?:sql|sqlite)?\s*\n?([\s\S]*?)```/i.exec(withoutThinking);
  let sql = (fenced ? fenced[1] : withoutThinking).trim();
  if (!fenced) {
    // Unfenced reply: start at the first SELECT/WITH so a leading sentence is ignored.
    const start = sql.search(/\b(SELECT|WITH)\b/i);
    if (start > 0) sql = sql.slice(start);
  }
  return sql.replace(/;\s*$/, '').trim();
}

/**
 * Replaces comments, string literals and quoted identifiers with blanks so
 * keyword checks only see real SQL tokens. A column named "delete" or a value
 * like 'drop-off' must not trip the safety check.
 */
export function maskSql(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
      out += ' ';
    } else if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
    } else if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) j += 2;
          else break;
        } else j++;
      }
      out += ch === "'" ? "''" : ' x ';
      i = j + 1;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** Deterministic safety rules. Returns a reason when the SQL must not run. */
export function checkSafety(sql: string): string | null {
  if (!sql.trim()) return 'The SQL is empty.';
  const masked = maskSql(sql).trim().replace(/;\s*$/, '');
  if (masked.includes(';')) return 'Only a single statement is allowed.';
  if (!/^\s*(SELECT|WITH)\b/i.test(masked)) return 'Only read-only SELECT (or WITH ... SELECT) queries are allowed.';
  const keyword = FORBIDDEN_RE.exec(masked);
  if (keyword) return `The keyword ${keyword[1].toUpperCase()} is not allowed in a read-only query.`;
  if (/\bREPLACE\s+INTO\b/i.test(masked)) return 'REPLACE INTO is not allowed in a read-only query.';
  const fn = FORBIDDEN_FUNCTIONS.exec(masked);
  if (fn) return `The function ${fn[1]}() is not allowed.`;
  return null;
}

/**
 * Validator agent: the safety rules first, then a syntax and schema check by
 * asking SQLite to compile the statement (unknown tables or columns fail here)
 * without running it.
 */
export function validateSql(db: Database, rawSql: string): ValidationResult {
  const sql = rawSql.trim().replace(/;\s*$/, '');
  const unsafe = checkSafety(sql);
  if (unsafe) return { ok: false, stage: 'safety', message: unsafe };
  try {
    db.prepare(sql).free();
  } catch (err) {
    return { ok: false, stage: 'syntax', message: err instanceof Error ? err.message : String(err) };
  }
  return { ok: true, sql };
}
