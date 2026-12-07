import { describe, expect, it } from 'vitest';
import { compareResults, normalizeCell } from '../src/lib/compare';
import { mean, rankModels, rmse, summarize, type Outcome } from '../src/lib/metrics';

describe('compareResults', () => {
  const gold = [
    ['web', 92333.85],
    ['mobile', 39108.35],
    ['store', 21083.25],
  ];

  it('ignores row order, column order, case and float noise', () => {
    const cand = [
      [21083.2500001, 'Store'],
      [92333.85, 'web'],
      [39108.35, 'mobile'],
    ];
    expect(compareResults(gold, cand)).toMatchObject({ score: 1, exact: true });
  });

  it('allows extra columns', () => {
    expect(compareResults([['Tents', 4.07]], [[1, 'Tents', 4.07, 12]]).score).toBe(1);
  });

  it('gives partial credit with F1', () => {
    const r = compareResults(gold, [['web', 92333.85]]);
    expect(r.precision).toBe(1);
    expect(r.recall).toBeCloseTo(1 / 3);
    expect(r.score).toBeCloseTo(0.5);
    expect(r.exact).toBe(false);
  });

  it('scores a wrong number as zero and handles empty sets', () => {
    expect(compareResults([[80]], [[79]]).score).toBe(0);
    expect(compareResults([], []).score).toBe(1);
    expect(compareResults([[1]], []).score).toBe(0);
  });

  it('treats numeric strings as numbers', () => {
    expect(normalizeCell('3.820')).toBe(normalizeCell(3.82));
  });
});

describe('metrics', () => {
  it('computes RMSE against a constant or a vector', () => {
    expect(rmse([1, 1, 1], 1)).toBe(0);
    expect(rmse([0.5, 1], 1)).toBeCloseTo(Math.sqrt(0.125));
    expect(rmse([0, 1], [1, 0])).toBe(1);
    expect(Number.isNaN(rmse([], 1))).toBe(true);
    expect(mean([1, 2, 3])).toBe(2);
  });

  it('penalises one big miss more than several small ones (why RMSE, not MAE)', () => {
    // Both models lose 0.4 points in total.
    const steady = rmse([0.9, 0.9, 0.9, 0.9], 1);
    const spiky = rmse([1, 1, 1, 0.6], 1);
    expect(spiky).toBeGreaterThan(steady);
  });

  it('summarises per model and ranks the lowest judge RMSE first', () => {
    const o = (modelKey: string, judgeScore: number, execScore: number, latencyMs = 100): Outcome => ({
      modelKey,
      questionId: 'q',
      judgeScore,
      execScore,
      latencyMs,
      failed: false,
    });
    const summaries = summarize([o('a', 1, 1), o('a', 0.6, 0), o('b', 0.9, 1), o('b', 0.9, 1), o('c', 0.9, 1, 50), o('c', 0.9, 1, 50)]);
    const ranked = rankModels(summaries);
    expect(ranked.map((s) => s.modelKey)).toEqual(['c', 'b', 'a']);
    const a = summaries.find((s) => s.modelKey === 'a')!;
    expect(a.execAccuracy).toBe(0.5);
    expect(a.judgeAgreementRmse).toBeCloseTo(Math.sqrt(0.36 / 2));
  });
});
