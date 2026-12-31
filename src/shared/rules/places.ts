/**
 * #636: the places of a campaign, their Threat Rating (Core PDF p.297-298) and where the character is. Pure, server and UI.
 * Only the names of the ratings are here; what one means is the book's text, which the GM gets by search.
 */
import { dedupNameKey } from '../types/gamedata.js';
import type { WorldState, WorldStateLocation } from '../types/session.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { ownValue } from '../utils/rawObject.js';

/** "Hot" (p.418) is none of them: the Hot Zone is an area rated Combat. */
export const THREAT_RATINGS = ['Executive', 'Corporate', 'Moderate', 'Combat', 'Outskirts'] as const;
export type ThreatRating = (typeof THREAT_RATINGS)[number];

/** Invented caps: characters of a name, and places the app keeps. */
export const PLACE_LIMITS = Object.freeze({ name: 100, places: 200 });

export const PLACE_ERRORS = Object.freeze({
  INVALID: 'Invalid place',
  NAME: 'A place needs a name of up to 100 characters',
  RATING: `A Threat Rating is one of ${THREAT_RATINGS.join(', ')}`,
  FULL: 'The list of places is full: remove one first',
  UNKNOWN: 'Place not found',
  TOO_MANY: 'One message moves the character once',
  FAILED: 'The place was not changed',
});
/** Every refusal text a client may show as it is. */
export const PLACE_REFUSALS: ReadonlySet<string> = new Set(Object.values(PLACE_ERRORS));

/** `threat_rating`: absent leaves it as it is, null takes it away. `here`: the character is there now. */
export interface PlaceChange { name: string; threat_rating?: ThreatRating | null; here: boolean }
/** `danger`: what a place from before the ratings says about itself. */
export interface PlaceView { name: string; threat_rating?: ThreatRating; danger?: string }
export interface PlacesView { current: string | null; places: PlaceView[] }

type PlacesOf = Pick<WorldState, 'locations' | 'current_location'>;

const clean = (raw: unknown): string => (typeof raw === 'string' ? stripInvisible(raw.replace(/\s+/g, ' ')).trim() : '');
const cap = (text: string): string => capCodePoints(text, PLACE_LIMITS.name).trim();
/** One key for every spelling; '' for what is no name. */
const keyOf = (raw: unknown): string => dedupNameKey(cap(clean(raw)));
const ratingOf = (raw: unknown): ThreatRating | undefined => (typeof raw === 'string' ? THREAT_RATINGS.find((r) => r.toLowerCase() === raw.trim().toLowerCase()) : undefined);
const nameOf = (place: unknown): unknown => (typeof place === 'object' && place !== null ? ownValue(place, 'name') : undefined);
const find = (state: PlacesOf, key: string): WorldStateLocation | undefined => (key === '' ? undefined : state.locations.find((l) => keyOf(nameOf(l)) === key));

const KEYS: ReadonlySet<string> = new Set(['name', 'threat_rating', 'here']);

/** A request as a change, or the text it is refused with. The length of the name is checked when the place is new (`applyPlaceChange`). */
export function readPlaceChange(raw: unknown): PlaceChange | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || Object.keys(raw).some((k) => !KEYS.has(k))) return PLACE_ERRORS.INVALID;
  const [name, rated, here] = [clean(ownValue(raw, 'name')), ownValue(raw, 'threat_rating'), ownValue(raw, 'here') ?? false];
  if (typeof here !== 'boolean') return PLACE_ERRORS.INVALID;
  if (keyOf(name) === '') return PLACE_ERRORS.NAME;
  if (rated === undefined || rated === null) return { name, ...(rated === null ? { threat_rating: null } : {}), here };
  const rating = ratingOf(rated);
  return rating ? { name, threat_rating: rating, here } : PLACE_ERRORS.RATING;
}

/** Changes the stored places; a refusal changes nothing. */
export function applyPlaceChange(state: PlacesOf, change: PlaceChange): string | null {
  let place = find(state, keyOf(change.name));
  if (!place) {
    if (Array.from(change.name).length > PLACE_LIMITS.name) return PLACE_ERRORS.NAME;
    if (state.locations.length >= PLACE_LIMITS.places) return PLACE_ERRORS.FULL;
    place = { name: change.name };
    state.locations.push(place);
  }
  if (change.threat_rating === null) delete place.threat_rating;
  else if (change.threat_rating) place.threat_rating = change.threat_rating;
  if (change.here) state.current_location = cap(clean(place.name));
  return null;
}

export function removePlace(state: PlacesOf, name: unknown): string | null {
  const key = keyOf(name);
  if (!find(state, key)) return PLACE_ERRORS.UNKNOWN;
  if (keyOf(state.current_location) === key) delete state.current_location;
  state.locations = state.locations.filter((l) => keyOf(nameOf(l)) !== key);
  return null;
}

function viewOf(place: WorldStateLocation): PlaceView {
  const [rating, danger] = [ratingOf(ownValue(place, 'threat_rating')), cap(clean(ownValue(place, 'dangerLevel')))];
  return { name: cap(clean(place.name)), ...(rating ? { threat_rating: rating } : {}), ...(danger ? { danger } : {}) };
}

/** Where the character is; null when nobody said so. The encounter tables (#638) and the response timer (#640) read the rating here. */
export function currentPlace(state: PlacesOf): PlaceView | null {
  const place = find(state, keyOf(state.current_location));
  return place ? viewOf(place) : null;
}

/** All places by name, the newest `PLACE_LIMITS.places` and always the current one. */
export function placesView(state: PlacesOf): PlacesView {
  const byKey = new Map<string, PlaceView>();
  for (const l of state.locations) {
    const key = keyOf(nameOf(l));
    if (key !== '' && !byKey.has(key)) byKey.set(key, viewOf(l));
  }
  const all = [...byKey.values()];
  const current = currentPlace(state)?.name ?? null;
  const newest = all.slice(-PLACE_LIMITS.places);
  const here = all.find((p) => p.name === current);
  return { current, places: here && !newest.includes(here) ? [here, ...newest.slice(1)] : newest };
}

/** Finds the table of the ratings (p.298) in the rulebook. */
export const threatRatingQuery = (rating: ThreatRating): string => `Threat Ratings table: ${rating}, how dangerous the area is`;
