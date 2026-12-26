/** Test helper (#546): since an install after creation is always rolled, a test that needs a known Humanity Loss sets the server's roll to the average. */
import request from 'supertest';
import type { Express } from 'express';
import type { Database } from 'better-sqlite3';
import type { InventoryService } from '../InventoryService.js';
import { SURGERY_ERRORS, type SurgeryOrder } from '../../../../shared/rules/surgery.js';
import type { Side } from '../../../../shared/data/cyberwareInstall.js';

/** What the helper needs from inside the service. */
interface Inside { db: { getDatabase(): Database }; rng: unknown }

const setToAverage = (db: Database): void => {
  db.prepare('UPDATE cyberware_hl_pending SET total = average').run();
};

/** #558: a surgeon who beats every DV of the synthetic catalog, for tests that put used cyberware back in. */
export const SURGEON: SurgeryOrder = Object.freeze({ method: 'medtech', tech: 20, skill_level: 10 });

/** `POST .../install`; the surgeon comes only when the piece needs one. */
export async function postInstall(app: Express, installUrl: string, body: object = {}): Promise<request.Response> {
  const res = await request(app).post(installUrl).send(body);
  return res.body?.error === SURGERY_ERRORS.CHOOSE ? request(app).post(installUrl).send({ ...body, ...SURGEON }) : res;
}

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
  return postInstall(app, installUrl, body);
}
