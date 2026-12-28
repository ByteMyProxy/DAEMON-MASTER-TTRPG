/**
 * #626: `campaigns.facedown`, who lost a Facedown to whom. In the database and not in the world state, since the tracker, which knows when somebody is
 * defeated, writes without it. Synchronous, always inside the caller's transaction. The rules are in `shared/combat/facedown.ts`.
 */
import type Database from 'better-sqlite3';
import { bindRow, readFacedowns, type FacedownState, type Opponent } from '../../../shared/combat/facedown.js';

export class FacedownStore {
  constructor(private readonly db: Database.Database) {}

  read(campaignId: string): FacedownState {
    return readFacedowns(this.db.prepare('SELECT facedown FROM campaigns WHERE id = ?').pluck().get(campaignId));
  }

  write(campaignId: string, state: FacedownState): void {
    this.db.prepare('UPDATE campaigns SET facedown = ? WHERE id = ?').run(JSON.stringify(state), campaignId);
  }

  /** Writes only what is new, so a tracker change that is none of its business costs one read. */
  private change(campaignId: string, step: (state: FacedownState) => FacedownState): void {
    const state = this.read(campaignId);
    const next = step(state);
    if (JSON.stringify(next) !== JSON.stringify(state)) this.write(campaignId, next);
  }

  /** An NPC joins the fight: `rows` are the ids in it. */
  comesIn(campaignId: string, who: Opponent & { row: string }, rows: ReadonlySet<string>): void {
    this.change(campaignId, (s) => ({ ...s, fears: bindRow(s.fears, who, rows) }));
  }

  renamed(campaignId: string, row: string, name: string): void {
    this.change(campaignId, (s) => ({
      ...s, ...(s.last && s.fears.some((f) => f.row === row && f.id === s.last?.fear_id) ? { last: { ...s.last, name } } : {}),
      fears: s.fears.map((f) => (f.row === row ? { ...f, name } : f)),
    }));
  }

  /** Core PDF p.195: until they have defeated them once. The tracker does not say by whom, so any defeat counts. */
  defeated(campaignId: string, who: { npc: string } | { player: ReadonlySet<string> }): void {
    this.change(campaignId, (s) => ({ ...s, fears: s.fears.filter((f) => ('npc' in who ? !(f.by === 'player' && f.row === who.npc) : !(f.by === 'npc' && f.row !== undefined && who.player.has(f.row)))) }));
  }

  fightOver(campaignId: string): void {
    this.change(campaignId, ({ decided: _decided, ...s }) => s);
  }

  /** Another character comes in. The message that called the last Facedown stays used. */
  forgetCharacter(campaignId: string): void {
    this.change(campaignId, ({ done }) => ({ fears: [], ...(done ? { done } : {}) }));
  }
}
