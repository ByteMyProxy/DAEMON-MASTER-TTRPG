#!/usr/bin/env node
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = path.join(__dirname, '..', 'data', 'database.sqlite');
const db = new Database(dbPath);

try {
  const allChars = db.prepare('SELECT id, name, role, data FROM characters').all() as Array<{
    id: string;
    name: string;
    role: string;
    data: string;
  }>;

  console.log(`📋 Found ${allChars.length} character(s) in library:\n`);

  for (const char of allChars) {
    try {
      const parsed = JSON.parse(char.data);
      console.log(`  • Name: ${char.name}`);
      console.log(`    Handle: ${parsed.handle || '(none)'}`);
      console.log(`    Role: ${char.role}`);
      console.log(`    ID: ${char.id}\n`);
    } catch (err) {
      console.log(`  • ${char.name} (could not parse data)\n`);
    }
  }

  // Search specifically for Frank/Vector
  console.log('\n🔍 Searching for Frank/Vector:');
  const frankByName = allChars.find(c => c.name.toLowerCase().includes('frank'));
  if (frankByName) {
    const parsed = JSON.parse(frankByName.data);
    console.log(`  ✅ Found by name: ${frankByName.name} (handle: ${parsed.handle})`);
  }

  const vectorByHandle = allChars.find(c => {
    try {
      const parsed = JSON.parse(c.data);
      return parsed.handle?.toLowerCase() === 'vector';
    } catch {
      return false;
    }
  });

  if (vectorByHandle) {
    const parsed = JSON.parse(vectorByHandle.data);
    console.log(`  ✅ Found by handle: ${parsed.name} (handle: ${parsed.handle})`);
  }

} finally {
  db.close();
}
