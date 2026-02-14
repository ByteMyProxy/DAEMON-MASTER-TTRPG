#!/usr/bin/env node
/**
 * Cleanup script: Keep Vector character, delete all other characters and campaigns
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = path.join(__dirname, '..', 'data', 'database.sqlite');
const campaignsDir = path.join(__dirname, '..', 'data', 'campaigns');

async function cleanup() {
  console.log('🧹 Starting cleanup...\n');

  const db = new Database(dbPath);

  try {
    // Accept character ID from CLI args, or use default dev ID
    const FRANK_VECTOR_ID = process.argv[2] || '2e54a29a-f7b5-4213-a757-854f1d48bea8';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(FRANK_VECTOR_ID)) {
      console.error('Invalid UUID format. Usage: cleanup-test-data.ts [character-uuid-to-keep]');
      process.exit(1);
    }

    // 1. Verify Frank/Vector exists
    const frankChar = db.prepare('SELECT id, name, data FROM characters WHERE id = ?').get(FRANK_VECTOR_ID) as {
      id: string;
      name: string;
      data: string;
    } | undefined;

    if (!frankChar) {
      console.error('❌ Frank/Vector character not found in library');
      console.error(`   Expected ID: ${FRANK_VECTOR_ID}`);
      process.exit(1);
    }

    const frankData = JSON.parse(frankChar.data);
    console.log(`✅ Found character to keep: ${frankChar.name} (handle: ${frankData.handle})`);

    // 2. Delete all campaigns (and their world-state.json files)
    const campaigns = db.prepare('SELECT id, name FROM campaigns').all() as Array<{ id: string; name: string }>;
    console.log(`\n📋 Found ${campaigns.length} campaign(s) to delete`);

    for (const campaign of campaigns) {
      // Delete world-state.json
      const campaignDir = path.join(campaignsDir, campaign.id);
      try {
        await fs.rm(campaignDir, { recursive: true, force: true });
        console.log(`  🗑️  Deleted campaign directory: ${campaign.name}`);
      } catch (err: any) {
        console.log(`  ⚠️  Could not delete directory for ${campaign.name}: ${err.message}`);
      }

      // Delete from database
      db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaign.id);
      console.log(`  ✅ Deleted campaign: ${campaign.name} (ID: ${campaign.id})`);
    }

    // 3. Delete all characters except Frank/Vector
    const allChars = db.prepare('SELECT id, name, data FROM characters').all() as Array<{
      id: string;
      name: string;
      data: string;
    }>;
    const toDelete = allChars.filter(c => c.id !== FRANK_VECTOR_ID);

    console.log(`\n👤 Found ${allChars.length} character(s) in library`);
    console.log(`   Keeping: ${frankChar.name} (handle: ${frankData.handle})`);
    console.log(`   Deleting: ${toDelete.length} character(s)`);

    for (const char of toDelete) {
      db.prepare('DELETE FROM characters WHERE id = ?').run(char.id);
      console.log(`  ✅ Deleted character: ${char.name} (ID: ${char.id})`);
    }

    // 4. Summary
    console.log('\n✨ Cleanup complete!');
    console.log(`\nRemaining data:`);
    console.log(`  • Characters: 1 (${frankChar.name} - handle: ${frankData.handle})`);
    console.log(`  • Campaigns: 0`);

  } finally {
    db.close();
  }
}

cleanup().catch(err => {
  console.error('❌ Cleanup failed:', err);
  process.exit(1);
});
