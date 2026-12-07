import type { SqlValue } from './types';

export interface ResultComparison {
  /** F1 over matched rows, 0..1. 1 means the same answer as the ground truth. */
  score: number;
  precision: number;
  recall: number;
  exact: boolean;
}

/** Normalises one cell so 3.8199999 and 3.82, or 'USA' and 'usa', compare equal. */
export function normalizeCell(value: SqlValue): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Uint8Array) return `blob:${value.length}`;
  const asNumber = typeof value === 'number' ? value : /^\s*-?\d+(\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
  if (!Number.isNaN(asNumber)) {
    const rounded = Math.round(asNumber * 100) / 100;
    return `n:${Object.is(rounded, -0) ? 0 : rounded}`;
  }
  return `s:${String(value).trim().toLowerCase()}`;
}

function countValues(row: SqlValue[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const v of row) {
    const key = normalizeCell(v);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** True when every value of the gold row appears in the candidate row (extra columns are allowed). */
function rowCovers(candidate: Map<string, number>, gold: Map<string, number>): boolean {
  for (const [key, n] of gold) if ((candidate.get(key) ?? 0) < n) return false;
  return true;
}

/**
 * Execution-based comparison of a candidate result with the ground truth.
 *
 * Column names and row order are ignored, and extra columns are allowed (a
 * query that also returns an id is still right). Each gold row is matched to
 * at most one candidate row; precision and recall over rows give an F1 score,
 * so a partly right answer earns partial credit.
 */
export function compareResults(gold: SqlValue[][], candidate: SqlValue[][]): ResultComparison {
  if (gold.length === 0 && candidate.length === 0) return { score: 1, precision: 1, recall: 1, exact: true };
  if (gold.length === 0 || candidate.length === 0) return { score: 0, precision: 0, recall: 0, exact: false };

  const candidates = candidate.map(countValues);
  const used = new Array<boolean>(candidates.length).fill(false);
  let matched = 0;
  for (const g of gold.map(countValues)) {
    const idx = candidates.findIndex((c, i) => !used[i] && rowCovers(c, g));
    if (idx !== -1) {
      used[idx] = true;
      matched++;
    }
  }
  const precision = matched / candidate.length;
  const recall = matched / gold.length;
  const score = matched === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { score, precision, recall, exact: matched === gold.length && candidate.length === gold.length };
}
