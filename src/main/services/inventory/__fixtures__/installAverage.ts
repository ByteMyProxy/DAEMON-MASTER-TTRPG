/** Test helper (#546): since an install after creation is always rolled, a test that needs a known Humanity Loss sets the server's roll to the average. */
import request from 'supertest';
import type { Express } from 'express';
import type { Database } from 'better-sqlite3';
import type { InventoryService } from '../InventoryService.js';
import type { Side } from '../../../../shared/data/cyberwareInstall.js';

/** What the helper needs from inside the service. */
interface Inside { db: { getDatabase(): Database }; rng: unknown }

const setToAverage = (db: Database): void => {
  db.prepare('UPDATE cyberware_hl_pending SET total = average').run();
};

export function installAverage(
  svc: InventoryService, characterId: string, inventoryId: string, side?: Side, host?: string, injuries?: unknown,
): ReturnType<InventoryService['installCyberware']> {
  const inside = svc as unknown as Inside;
  const rng = inside.rng;
  inside.rng = () => 1; // the dice a test has scripted stay for its own rolls
  try { svc.rollHumanityLossForInstall(characterId, inventoryId, side, host, injuries); } finally { inside.rng = rng; }
  setToAverage(inside.db.getDatabase());
  return svc.installCyberware(characterId, inventoryId, side, host, injuries);
}

/** The same over HTTP; `installUrl` ends in `/install`. A refused roll goes on to the install, whose answer is returned. */
export async function postInstallAverage(app: Express, db: Database, installUrl: string, body: object = {}): Promise<request.Response> {
  await request(app).post(installUrl.replace(/install$/, 'hl-roll')).send(body);
  setToAverage(db);
  return request(app).post(installUrl).send(body);
}
