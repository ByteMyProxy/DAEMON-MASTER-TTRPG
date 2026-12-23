import type { ServiceRequest } from '../server.js';

/**
 * After the DB commit, mirror a campaign character's Humanity (#292), maximum HP, Death Save and sheet areas (#487)
 * into world-state.json. The DB is already committed, so a failed mirror is logged (fixed text, no character data) and
 * the request still succeeds; the next change of the character mirrors the committed values again.
 */
export async function mirrorSheet(svc: ServiceRequest['services'], campaignId: string | null): Promise<void> {
  if (!campaignId) return;
  try {
    await svc.campaignManager.mirrorCharacterSheet(campaignId);
  } catch {
    console.error('[inventory] world-state character mirror failed');
  }
}
