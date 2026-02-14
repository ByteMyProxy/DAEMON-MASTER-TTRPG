#!/usr/bin/env node
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = path.join(__dirname, '..', 'data', 'database.sqlite');
const db = new Database(dbPath);

// SECURITY: Allowlist of known tables to prevent SQL injection via adversary-controlled table names
const ALLOWED_TABLES = new Set([
  'campaigns', 'sessions', 'snapshots', 'pdf_documents',
  'text_chunks', 'entities', 'characters', 'schema_version',
]);

try {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();

  console.log('📋 Tables in database:\n');
  for (const table of tables as Array<{ name: string }>) {
    console.log(`  • ${table.name}`);

    // SECURITY: Only query allowlisted tables (table names can't be parameterized in SQLite)
    if (ALLOWED_TABLES.has(table.name)) {
      try {
        const escaped = table.name.replace(/"/g, '""');
        const count = db.prepare(`SELECT COUNT(*) as count FROM "${escaped}"`).get() as { count: number };
        console.log(`    Rows: ${count.count}`);
      } catch (err) {
        console.log(`    (could not count rows)`);
      }
    } else {
      console.log(`    (skipped — not in allowlist)`);
    }
  }
} finally {
  db.close();
}
