import { beforeAll, describe, expect, it } from 'vitest';
import type { Database } from 'sql.js';
import { checkSafety, extractSql, maskSql, validateSql } from '../src/lib/validator';
import { executeQuery } from '../src/lib/db';
import { testDb } from './helpers';

let db: Database;
beforeAll(async () => {
  db = await testDb();
});

describe('extractSql', () => {
  it('takes the fenced block and drops the trailing semicolon', () => {
    expect(extractSql('Here you go:\n```sql\nSELECT 1;\n```\nDone.')).toBe('SELECT 1');
  });
  it('drops reasoning tags and leading prose when unfenced', () => {
    expect(extractSql('<think>hmm; DROP</think>The query is SELECT name FROM products;')).toBe('SELECT name FROM products');
  });
});

describe('checkSafety', () => {
  it.each([
    ['DELETE FROM orders', 'Only read-only'],
    ['SELECT 1; DROP TABLE orders', 'single statement'],
    ['WITH x AS (SELECT 1) DELETE FROM orders', 'DELETE'],
    ['PRAGMA table_info(orders)', 'Only read-only'],
    ["SELECT load_extension('x')", 'load_extension'],
    ['SELECT 1 /* ; */ ; ATTACH DATABASE x AS y', 'single statement'],
    ['', 'empty'],
  ])('rejects %s', (sql, reason) => {
    expect(checkSafety(sql)).toContain(reason);
  });

  it.each([
    "SELECT name FROM products WHERE name = 'Drop; delete me'",
    'SELECT "delete" FROM (SELECT 1 AS "delete")',
    "SELECT replace(name, 'Tent', 'Shelter') FROM products",
    'WITH t AS (SELECT 1 AS n) SELECT n FROM t -- update later',
    'select count(*) from orders;',
  ])('allows %s', (sql) => {
    expect(checkSafety(sql)).toBeNull();
  });

  it('masks literals and comments but keeps structure', () => {
    expect(maskSql("SELECT 'a;b' -- x;\nFROM t")).toBe("SELECT ''  \nFROM t");
  });
});

describe('validateSql', () => {
  it('accepts a valid query', () => {
    expect(validateSql(db, 'SELECT COUNT(*) FROM orders;')).toEqual({ ok: true, sql: 'SELECT COUNT(*) FROM orders' });
  });
  it('reports unknown columns as a syntax-stage error', () => {
    const r = validateSql(db, 'SELECT revenue FROM orders');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.stage).toBe('syntax');
      expect(r.message).toMatch(/no such column/);
    }
  });
});

describe('read-only database', () => {
  it('refuses writes even if the validator were bypassed', () => {
    expect(() => db.exec('DELETE FROM orders')).toThrow(/readonly|read-only|query_only/i);
  });
  it('caps rows', () => {
    const r = executeQuery(db, 'SELECT * FROM order_items', 10);
    expect(r.rows).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });
});
