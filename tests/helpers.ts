import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSqlJs, openDatabase } from '../src/lib/db';

export async function testDb() {
  const SQL = await loadSqlJs();
  return openDatabase(SQL, readFileSync(fileURLToPath(new URL('../src/data/shop.sql', import.meta.url)), 'utf8'));
}
