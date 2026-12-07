export const PROVIDERS = ['groq', 'gemini'] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface ModelRef {
  provider: Provider;
  model: string;
}

export const modelKey = (m: ModelRef) => `${m.provider}:${m.model}`;

export type SqlValue = number | string | Uint8Array | null;

export interface QueryResult {
  columns: string[];
  rows: SqlValue[][];
  /** True when the result was cut at the row limit. */
  truncated: boolean;
  ms: number;
}

export type Difficulty = 'easy' | 'medium' | 'hard' | 'safety';
export type Refusal = 'unsafe' | 'out_of_scope';

export interface GroundTruthItem {
  id: string;
  difficulty: Difficulty;
  question: string;
  /** Gold SQL; null for questions the pipeline should refuse. */
  sql: string | null;
  expected?: { columns: string[]; rows: SqlValue[][] };
  expectRefusal?: Refusal;
}
