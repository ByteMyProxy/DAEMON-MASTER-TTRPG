/**
 * Current / maximum trackers (#488): the Luck Pool (Core PDF p.73, p.131), EMP lowered by Humanity (p.81) and Humanity
 * against the maximum the installed cyberware leaves. The Overview, the Session Hub and the quick view all read these,
 * so they always show the same numbers. Pure; the rules live in `@shared/rules`.
 */
import { humanityPanelModel, type HumanityPanelInput } from '@/components/character/tabs/humanityView';
import { currentLuck, maxLuck } from '@shared/rules/luck';
import { asObject, ownValue } from '@shared/utils/rawObject';

export interface Tracker {
  current: number;
  /** Null while the maximum is not known (inventory rows not loaded). */
  max: number | null;
}

export interface CharacterTrackers {
  luck: Tracker | null;
  emp: Tracker | null;
  humanity: Tracker | null;
}

export interface TrackerRow { item_name: string; item_category: string; item_data: string | null; equipped: number }

/** `rows` are the character's inventory rows, or null while they are not known. A missing STAT gives null (#252). */
export function characterTrackers(
  character: object,
  rows: readonly TrackerRow[] | null,
  lookup: HumanityPanelInput['lookup'],
): CharacterTrackers {
  const luckMax = maxLuck(character);
  const luck = currentLuck(character);
  const emp = ownValue(asObject(ownValue(character, 'stats')), 'EMP');
  const model = typeof emp === 'number' && Number.isInteger(emp) && emp >= 0 && emp <= 20
    ? humanityPanelModel({
      humanity: ownValue(character, 'humanity'),
      baseEmp: emp,
      installedRows: (rows ?? []).filter((r) => r.item_category === 'cyberware' && r.equipped === 1),
      lookup,
    })
    : null;
  return {
    luck: luck === null || luckMax === null ? null : { current: luck, max: luckMax },
    emp: model && { current: model.effectiveEmp, max: model.baseEmp },
    humanity: model && { current: model.current, max: rows ? model.max : null },
  };
}

/** `'3 / 7'`, `'40 / —'` while the maximum is unknown, `'—'` without the STAT. */
export function trackerText(t: Tracker | null): string {
  return t ? `${t.current} / ${t.max ?? '—'}` : '—';
}
