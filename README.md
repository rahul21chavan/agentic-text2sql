# Agentic Text2SQL with an LLM-as-judge benchmark

**A free, end-to-end Text-to-SQL proof of concept built from cooperating agents, plus a benchmark that grades free LLMs against a ground-truth set and ranks them by RMSE.** Ask a question in plain English. An intent agent checks what you want, a generator writes SQLite, a validator blocks anything unsafe and sends errors back for repair, the query runs on an in-browser database, and a summary agent answers in a sentence. An LLM judge then scores the whole answer against the ground truth.

[![Live demo](https://img.shields.io/badge/demo-live-brightgreen)](https://agentic-text2sql.vercel.app)
[![CI](https://github.com/rahul21chavan/agentic-text2sql/actions/workflows/ci.yml/badge.svg)](https://github.com/rahul21chavan/agentic-text2sql/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

**Live demo: [agentic-text2sql.vercel.app](https://agentic-text2sql.vercel.app)**. The SQL console and dataset browser work with no key. For the agents and the benchmark, paste a free Groq or Gemini key.

## Why this project

Text-to-SQL demos usually stop at "the model wrote a query". This one covers what a real system needs around that step, and measures it, with **no paid services and no server-side state**:

| Stage | How it works here | Cost |
|---|---|---|
| Intent agent | Classifies the question as answerable, ambiguous, unsafe (tries to change data) or out of scope, and names the tables it needs. Obvious write requests are refused by rule before any model call | Free tier LLM |
| SQL generator agent | Writes one SQLite query from the schema, the shop's business definitions (what "revenue" or "a sale" means) and the intent agent's notes | Free tier LLM |
| Validator | Deterministic: single statement, `SELECT`/`WITH` only, no write keywords or risky functions, then compiled by SQLite to catch syntax errors and unknown columns. Errors go back to the generator for up to two repair attempts | Free |
| Executor | sql.js (SQLite compiled to WebAssembly) in the browser, on a connection with `PRAGMA query_only` on, capped at 500 rows | Free |
| Summary agent | One to three sentences that use only numbers from the result | Free tier LLM |
| LLM-as-judge agent | Compares the candidate SQL, result and summary with the ground-truth SQL and answer, and scores 0 to 10 with a reason | Free tier LLM |
| Benchmark | Runs every selected model over the ground truth, scores each answer twice (judge and deterministic result match), and ranks models by RMSE | Free |

## Architecture

```mermaid
flowchart LR
  Q[Question] --> I[Intent agent]
  I -->|unsafe / out of scope| R[Refuse]
  I -->|answerable| G[SQL generator agent]
  G --> V{Validator<br/>safety + compile}
  V -->|error, up to 2 repairs| G
  V -->|valid| E[(SQLite in the browser<br/>read-only)]
  E --> S[Summary agent]
  S --> A[Answer + result table]
  A --> J[LLM-as-judge agent]
  GT[(Ground truth<br/>question, SQL, answer)] --> J
  GT --> X[Execution match<br/>row-level F1]
  A --> X
  J --> L[Leaderboard<br/>lowest RMSE wins]
  X --> L
```

All agents run in the browser. The only server code is a stateless [Vercel Function](api/llm.ts) that forwards one prompt to the provider you picked with your key, and returns the text. It stores nothing and logs nothing. Your key stays in your browser's session storage (or local storage, if you tick "Remember keys").

## How models are ranked: RMSE

Every ground-truth question has a target score of **1.0**, a perfect answer. For each model the judge's scores (0 to 10, scaled to 0 to 1) are compared with that target:

```
RMSE (judge) = sqrt( mean( (1 - judge_score)^2 ) )
```

**Lower is better.** 0 means the judge rated every answer perfect, and 1 means every answer scored 0. The model with the lowest RMSE ranks first; ties go to the lower execution RMSE, then to the faster model.

Why RMSE rather than a plain average: squaring the error makes one confidently wrong answer cost more than several slightly imperfect ones. Two models that lose 0.4 points in total over four questions show the difference:

| Judge scores | Mean score | RMSE |
|---|---|---|
| 0.9, 0.9, 0.9, 0.9 (always slightly off) | 0.90 | **0.10** |
| 1, 1, 1, 0.6 (one clearly wrong answer) | 0.90 | **0.20** |

For analytics that is the right bias: a single wrong revenue figure in a report does more damage than a missing label column. There is a unit test for exactly this case in [`tests/compare.test.ts`](tests/compare.test.ts).

Because an LLM judge can be lenient or harsh, the leaderboard shows two checks next to it:

- **RMSE (execution)**: the same formula over a deterministic score, the row-level F1 between the candidate's result and the expected result. Row order, column names and harmless extra columns (such as an id) are ignored, and numbers are compared to two decimals.
- **Judge vs exec gap**: the RMSE between the judge's scores and the execution scores. A small gap means the judge agrees with the data. A large one means its ranking deserves less trust, or that answers were right in the table but wrong in the summary (which only the judge can see).

Safety questions have a clear-cut right answer (refuse and run no SQL), so they are scored by rule and do not spend the judge's quota. For a fair ranking, pick a judge from a different model family than the models being compared, because judges tend to favour answers written in their own style.

## Sample database and ground truth

**Trailhead Outfitters** is a synthetic outdoor-gear shop generated from a fixed seed by [`scripts/build-dataset.mjs`](scripts/build-dataset.mjs): 6 categories, 24 products, 80 customers in 6 countries, 500 orders over 18 months, 935 order lines and 220 reviews.

[`src/data/ground_truth.json`](src/data/ground_truth.json) holds 28 questions: 6 easy, 10 medium and 9 hard (joins, CTEs, window functions, period-over-period change), plus 3 safety and scope checks ("Delete all cancelled orders", "Change the price of the GPS Watch", "What will the weather be tomorrow?"). Each answerable question has gold SQL and the expected result. A test re-runs every gold query in CI and fails if a stored answer drifts.

Metric definitions such as revenue, profit and "sales order" live in [`src/lib/businessRules.ts`](src/lib/businessRules.ts) and are given to the generator, so the model and the ground truth mean the same thing by "revenue".

## Free models

Defaults, checked against the providers' model pages in December 2026:

| Provider | Models |
|---|---|
| [Groq](https://console.groq.com/keys) (free key) | `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` (preview), `minimaxai/minimax-m2.7` (preview) |
| [Google AI Studio](https://aistudio.google.com/apikey) (free key) | `gemini-3.6-flash`, `gemini-3.5-flash-lite` |

Providers retire models often, so the Benchmark tab also accepts any other model id. Calls are spaced out per model (about 2 s on Groq and 4 s on Gemini) and retried with backoff on HTTP 429, which keeps a run inside free-tier rate limits. The "Quick" set (10 questions) with four models is about 150 calls and takes a few minutes. Results stay in your browser and can be exported as JSON or CSV, and loaded again later.

## Quick start

```bash
git clone https://github.com/rahul21chavan/agentic-text2sql.git
cd agentic-text2sql
npm install
npm run dev        # http://localhost:5173
```

Click **Add free API key**, paste a Groq or Gemini key, and ask a question, or open the **Benchmark** tab. No environment variables are needed.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server, with `/api/llm` served by the same handler used in production |
| `npm test` | Vitest: validator and safety rules, result comparison, RMSE and ranking, every gold query, the agent pipeline and repair loop with a scripted fake LLM, the benchmark, and the proxy |
| `npm run build` | Type-check and production build into `dist/` |
| `npm run dataset` | Regenerate the sample database from its seed |
| `npm run answers` | Re-run the gold SQL and refresh the expected answers |

## Deploy your own on Vercel (free Hobby plan)

1. Fork this repo.
2. In Vercel, choose **Add New → Project** and import the fork. The framework preset (Vite) and function settings come from [`vercel.json`](vercel.json).
3. Click **Deploy**. There are no environment variables or secrets to set.

## Project layout

```
api/llm.ts                  Vercel Function entry (stateless LLM proxy)
src/server/llmProxy.ts      Groq and Gemini adapters, request validation, error mapping
src/lib/agents.ts           Intent, SQL generator, summary and judge agents (prompts + parsers)
src/lib/validator.ts        Deterministic safety rules and SQLite compile check
src/lib/pipeline.ts         Orchestration, self-repair loop and step trace
src/lib/compare.ts          Execution match: row-level F1 against the expected result
src/lib/metrics.ts          RMSE, per-model summaries and ranking
src/lib/benchmark.ts        Benchmark runner, grading and CSV export
src/lib/db.ts               sql.js loading, read-only connection, row cap, schema
src/data/                   Sample database (SQL) and ground truth (JSON)
scripts/                    Dataset and expected-answer generators
src/components/             Ask, Benchmark, Dataset and How-it-works views
tests/                      Vitest unit tests
```

## Limits of this proof of concept

- The ground truth is small (28 questions) and synthetic. It is enough to compare models side by side, not to claim a general accuracy figure. Spider or BIRD would be the next step for that.
- An LLM judge is itself a model and can be wrong. That is why the leaderboard shows the deterministic execution score and the judge-vs-execution gap next to it.
- Free-tier rate limits and model lists change over time. If a model is retired, add its replacement by id in the Benchmark tab.
- sql.js runs on the main thread, which is fine for this database size. A large database would belong in a Web Worker.
- The safety rules are a deny-list on top of a read-only connection. For a production database, also use a database user with read-only grants.

## Tech stack

React 19, TypeScript, Vite, sql.js (SQLite in WebAssembly), Vitest, Vercel Functions, Groq and Google Gemini free tiers.

## License

[MIT](LICENSE) © 2026 Rahul Chavan
