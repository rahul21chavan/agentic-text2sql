import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type { QueryResult, SqlValue } from './types';

export const MAX_ROWS = 500;

let sqlJs: Promise<SqlJsStatic> | null = null;

/** Loads the sql.js WebAssembly build once. `wasmUrl` is needed in the browser. */
export function loadSqlJs(wasmUrl?: string): Promise<SqlJsStatic> {
  sqlJs ??= initSqlJs(wasmUrl ? { locateFile: () => wasmUrl } : undefined);
  return sqlJs;
}

/**
 * Creates the in-memory sample database from its seed script and switches it
 * to read-only, so nothing the agents generate can change the data even if it
 * got past the validator.
 */
export function openDatabase(SQL: SqlJsStatic, seedSql: string): Database {
  const db = new SQL.Database();
  db.exec(seedSql);
  db.exec('PRAGMA query_only = ON;');
  return db;
}

/** Runs one statement and returns at most `maxRows` rows. */
export function executeQuery(db: Database, sql: string, maxRows = MAX_ROWS): QueryResult {
  const started = performance.now();
  const stmt = db.prepare(sql);
  try {
    const columns = stmt.getColumnNames();
    const rows: SqlValue[][] = [];
    let truncated = false;
    while (stmt.step()) {
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
      rows.push(stmt.get() as SqlValue[]);
    }
    return { columns, rows, truncated, ms: performance.now() - started };
  } finally {
    stmt.free();
  }
}

/** The CREATE TABLE statements, in a stable order, for the SQL generator's prompt. */
export function schemaDdl(db: Database): string {
  const [res] = db.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid");
  return (res?.values ?? []).map(([sql]) => `${sql};`).join('\n\n');
}

export interface TableInfo {
  name: string;
  rows: number;
  columns: { name: string; type: string; pk: boolean }[];
}

export function listTables(db: Database): TableInfo[] {
  const [res] = db.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid");
  return (res?.values ?? []).map(([name]) => {
    const table = String(name);
    const [info] = db.exec(`PRAGMA table_info("${table}")`);
    const [count] = db.exec(`SELECT COUNT(*) FROM "${table}"`);
    return {
      name: table,
      rows: Number(count?.values[0]?.[0] ?? 0),
      columns: (info?.values ?? []).map((c) => ({ name: String(c[1]), type: String(c[2]), pk: Number(c[5]) > 0 })),
    };
  });
}
