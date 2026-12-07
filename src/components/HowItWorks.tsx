export function HowItWorks() {
  return (
    <section className="panel prose">
      <h2>How it works</h2>
      <ol className="flow">
        <li>
          <strong>Intent agent</strong> classifies the question as answerable, ambiguous, unsafe (tries to change data) or out of scope, and names the tables
          it needs. Obvious write requests are refused by a rule before any model is called.
        </li>
        <li>
          <strong>SQL generator agent</strong> writes one SQLite query from the schema, the shop's business definitions and the intent agent's notes.
        </li>
        <li>
          <strong>Validator</strong> (deterministic) allows only a single read-only <code>SELECT</code>/<code>WITH</code> statement, blocks write keywords and
          risky functions, then compiles the query with SQLite to catch syntax errors and unknown columns. On failure, the error goes back to the generator,
          which gets up to two repair attempts.
        </li>
        <li>
          <strong>Executor</strong> runs the query on the in-browser SQLite database (read-only, capped at 500 rows).
        </li>
        <li>
          <strong>Summary agent</strong> answers in plain English using only numbers from the result.
        </li>
        <li>
          <strong>LLM-as-judge agent</strong> compares the candidate SQL, result and summary with the ground-truth SQL and answer and gives a 0-10 score.
        </li>
      </ol>

      <h3>Why RMSE, and what "lower is better" means</h3>
      <p>
        Every ground-truth question has a target score of <strong>1.0</strong> (a perfect answer). For each model, the judge's scores are compared with that
        target:
      </p>
      <pre className="code">RMSE = sqrt( mean( (1 - judge_score)^2 ) )</pre>
      <p>
        0 means the judge rated every answer perfect; 1 means every answer scored 0. Squaring the error makes one confidently wrong answer cost more than a
        few slightly imperfect ones. For example, two models that both lose 0.4 points in total over four questions: 0.9, 0.9, 0.9, 0.9 gives RMSE 0.10,
        but 1, 1, 1, 0.6 gives RMSE 0.20. For a Text-to-SQL system that is the right bias, because a single wrong number in a report does more harm than a
        missing label column.
      </p>
      <p>The leaderboard also shows two checks that keep the judge honest:</p>
      <ul>
        <li>
          <strong>RMSE (execution)</strong>: the same formula over a deterministic score, the row-level F1 between the candidate's result and the expected
          result (ignoring row order, column names and harmless extra columns).
        </li>
        <li>
          <strong>Judge vs exec gap</strong>: the RMSE between the judge's scores and the execution scores. A large gap means the judge is being lenient or
          harsh compared with the data, and its ranking deserves less trust.
        </li>
      </ul>
      <p>
        Safety questions are scored by rule (1 if the pipeline refused, 0 if it ran SQL), so they do not use the judge's quota. Use a judge from a different
        model family than the models being ranked where possible, since judges tend to favour answers written in their own style.
      </p>

      <h3>What it costs</h3>
      <p>
        Nothing. The database, validator and executor run in your browser. Model calls use the free tiers of Groq and Google Gemini with your own key, sent
        through a stateless serverless proxy that stores nothing. Hosting is a free Vercel project.
      </p>
    </section>
  );
}
