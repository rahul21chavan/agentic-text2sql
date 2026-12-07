/**
 * Runs every gold SQL query in src/data/ground_truth.json against the sample
 * database and stores the result as the expected answer.
 *
 *   npm run answers
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const SQL = await initSqlJs();
const db = new SQL.Database();
db.exec(readFileSync(path('../src/data/shop.sql'), 'utf8'));

const items = JSON.parse(readFileSync(path('../src/data/ground_truth.json'), 'utf8'));
for (const item of items) {
  if (!item.sql) continue;
  const [res] = db.exec(item.sql);
  item.expected = { columns: res?.columns ?? [], rows: res?.values ?? [] };
}
writeFileSync(path('../src/data/ground_truth.json'), JSON.stringify(items, null, 2) + '\n');
for (const item of items) console.log(item.id, JSON.stringify(item.expected ?? item.expectRefusal));
