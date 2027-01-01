/** Fixed texts of a repair (#495), shared by the Combat window and the Cyberware tab. Pure. */
import { VEHICLE_SKILLS, hoursText } from '@shared/data/itemRepair';
import type { RepairRule, RepairSkill } from '@shared/data/itemRepair';
import type { RepairDone, RepairResult } from '@shared/types/combat';
import { modifierNote } from '@shared/dice/modifiers';
import { displayNameFor } from './sourcebookRegistry';

/** `Basic Tech check, DV15, 1 day (Core Rulebook, Item Repair)`; '' without a rule. */
export function repairRuleText({ skill, rule }: { skill: RepairSkill | null; rule: RepairRule | null }): string {
  if (!rule || !skill) return '';
  return `${skill} check, DV${rule.dv}, ${hoursText(rule.hours)} (${rule.source ? `${displayNameFor(rule.source)}, ` : ''}${(VEHICLE_SKILLS as readonly string[]).includes(skill) ? 'Vehicle' : 'Item'} Repair)`;
}

/** The check and what it started. */
export function repairStartText({ name, skill, check, rule, success, job }: RepairResult): string {
  return `${name}: ${job.helper ? `${job.helper.name}, ` : ''}${skill} ${check.total}${modifierNote(check.applied_modifiers)} vs DV${rule.dv}. ${success
    ? `Success: repaired after ${hoursText(job.hours)} of work.`
    : `Failure: noticed after ${hoursText(job.hours)}, then the work starts over.`}`;
}

export const repairDoneText = ({ name, success }: RepairDone): string => (
  success ? `${name} is repaired.` : `${name} is still damaged: the repair failed.`
);
