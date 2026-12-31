import { DANGER_LABELS } from '@shared/rules/jobs';
import type { MissionView } from '@shared/rules/missions';
import type { MissionType } from '@shared/types/mission';

export const TYPE_LABELS: Record<MissionType, string> = { datasteal: 'Data theft', extraction: 'Extraction', sabotage: 'Sabotage' };

export const eb = (n: number): string => `${n.toLocaleString()} eb`;

/** "Dangerous job · pays 1,430 eb per person · from Tam" */
export const aboutText = ({ danger, pay, fixer }: Pick<MissionView, 'danger' | 'pay' | 'fixer'>): string =>
  [danger ? DANGER_LABELS[danger] : 'No danger tier', pay !== undefined ? `pays ${eb(pay)} per person` : 'pay agreed at the table', `from ${fixer}`].join(' · ');

/** How a finished job went. A partly done one is stored as failed. */
export const endText = ({ status, paid }: Pick<MissionView, 'status' | 'paid'>): string =>
  `${status === 'completed' ? 'Done' : 'Failed or partly done'}${paid === undefined ? '' : ` · ${paid > 0 ? `${eb(paid)} paid` : 'nothing paid'}`}`;

/** "2 more you do not know yet" */
export const moreText = (n: number): string | null => (n > 0 ? `${n} more you do not know yet` : null);
