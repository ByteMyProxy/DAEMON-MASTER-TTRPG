// #636: a `location.current` mutation of a GM message says where the character is now, with the place's Threat Rating. The server checks both.
import type { MechanicsBlock, StateMutation } from '@shared/types/chat';
import { PLACE_ERRORS, PLACE_REFUSALS, placesView, type PlacesView, type PlaceView } from '@shared/rules/places';
import { ApiError } from '@/lib/api';
import { GM_COMBAT_ERRORS, type GmCombatOutcome, type GmPost } from '@/lib/gmCombat';

export const isGmPlace = (m: StateMutation): boolean => m.field === 'location.current';
export const hasGmPlace = (block: MechanicsBlock): boolean => (block.state_mutations ?? []).some(isGmPlace);

export const placeText = ({ name, threat_rating }: PlaceView): string => `${name}${threat_rating ? ` (${threat_rating})` : ''}`;

export async function applyGmPlace(campaignId: string, block: MechanicsBlock, post: GmPost): Promise<GmCombatOutcome[]> {
  const [first, ...more] = (block.state_mutations ?? []).filter(isGmPlace);
  if (!first) return [];
  const rest: GmCombatOutcome[] = more.length > 0 ? [{ kind: 'refused', text: PLACE_ERRORS.TOO_MANY }] : [];
  try {
    // Rebuilt key by key; without a rating the place keeps the one it has
    const { current, places } = await post('/api/game/place', { campaign_id: campaignId, name: first.value, threat_rating: first.threat_rating ?? undefined, here: true }) as PlacesView;
    const place = places.find((p) => p.name === current);
    return [place ? { kind: 'applied', text: `Now at ${placeText(place)}` } : { kind: 'refused', text: PLACE_ERRORS.FAILED }, ...rest];
  } catch (err) {
    const text = err instanceof ApiError && err.status === 429 ? GM_COMBAT_ERRORS.RATE_LIMITED
      : err instanceof ApiError && PLACE_REFUSALS.has(err.message) ? err.message : PLACE_ERRORS.FAILED;
    return [{ kind: 'refused', text }, ...rest];
  }
}

/** What the card shows for the mutation itself; stored model text can have any shape. */
export function placeLabel(m: StateMutation): string {
  const [place] = placesView({ locations: [{ name: m.value as string, threat_rating: m.threat_rating as PlaceView['threat_rating'] }] }).places;
  return place ? placeText(place) : '?';
}
