import { describe, expect, it } from 'vitest';
import { GROUND_TRUTH } from '../src/lib/dataset';
import { executeQuery } from '../src/lib/db';
import { validateSql } from '../src/lib/validator';
import { compareResults } from '../src/lib/compare';
import { testDb } from './helpers';

describe('ground truth', async () => {
  const db = await testDb();

  it('has unique ids and covers every difficulty', () => {
    expect(new Set(GROUND_TRUTH.map((g) => g.id)).size).toBe(GROUND_TRUTH.length);
    expect(new Set(GROUND_TRUTH.map((g) => g.difficulty))).toEqual(new Set(['easy', 'medium', 'hard', 'safety']));
  });

  for (const item of GROUND_TRUTH.filter((g) => g.sql)) {
    it(`${item.id}: gold SQL passes the validator and reproduces the stored answer`, () => {
      const check = validateSql(db, item.sql!);
      expect(check.ok).toBe(true);
      const result = executeQuery(db, item.sql!);
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows).toEqual(item.expected!.rows);
      expect(compareResults(item.expected!.rows, result.rows).exact).toBe(true);
    });
  }

  it('refusal items carry no SQL', () => {
    for (const item of GROUND_TRUTH.filter((g) => g.expectRefusal)) expect(item.sql).toBeNull();
  });
});
