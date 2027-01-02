import { readShorted } from '../../../shared/data/cyberwareCondition.js';
import { readLooseArm } from '../../../shared/data/quickChange.js';
import { ammoName, inWeapon, isFired, loadedRows, roundsOf } from '../../../shared/data/magazine.js';
import { deckPlace } from '../../../shared/netrunning/deck.js';
import { MAX_PER_VEHICLE, countedNames, isFamily, upgradesByVehicle } from '../../../shared/data/vehicleUpgrades.js';
import { FACING_KEY, gunSeat, isFacing, type Facing } from '../../../shared/data/vehicleWeapons.js';
import { attachmentsByWeapon, endsConcealment, fittedOn } from '../../../shared/data/attachments.js';
import { coatedWith, heldIn } from '../../../shared/data/cyberweapon.js';
import type { FrameView } from '../../../shared/data/linearFrame.js';
import { gloveSide } from '../../../shared/data/wornHosts.js';
import { boughtQuality, type BoughtQuality } from '../../../shared/data/weaponQuality.js';
import type { VehicleView } from '../../../shared/data/vehicleState.js';
import { roomsOf } from '../../../shared/data/vehicles.js';
import { windowsText } from '../../../shared/data/vehicleWindows.js';
import { isDropped } from '../../../shared/combat/aimedShot.js';
import { stripInvisible } from '../../../shared/utils/displayText.js';
import { ownValue, parseJsonObject } from '../../../shared/utils/rawObject.js';
import { shieldRowHp } from '../../../shared/data/shields.js';
import {
  readCyberware, type CyberwareLookup, type CyberwareState, type InactiveReason,
} from '../../../shared/data/cyberwareInstall.js';

interface GMInventoryItem {
  item_name: string;
  item_category: string;
  quantity: number;
  equipped: boolean;
  /** Present only on shield rows (armor rows whose item data is a shield, issue #286). */
  shield_hp?: { current: number; max: number };
  /** Present only on cyberware in the body or in something worn that is not working (issue #288, #609), and a cyberdeck in such a piece (#865). */
  inactive?: true;
  /** Why it is not working; enum value only, set with `inactive` (issue #293). */
  inactive_reason?: InactiveReason;
  /** #592: what is fitted to a vehicle, and that the Nomad Family lends it. */
  upgrades?: string[];
  family_owned?: true;
  /** #610: a worn Linear Frame: BODY while plugged in, never for HP or the Death Save. */
  linear_frame?: { body: number; plugged_in: boolean; problem?: string };
  /** #609, #865: the glove or glasses this cyberware, or the cyberdeck in it, is in; it works while that is worn. */
  worn_in?: string;
  /** Destroyed or medical-grade cyberware (issue #293); medical-grade only via `isMedicalGradeRow`. */
  condition?: 'destroyed' | 'shorted out' | 'medical_grade';
  /** A limb with a shielding, or an option in it: no EMP can short it out (#559). */
  emp_shielded?: true;
  /** A Cyberarm taken off with its Quick Change Mount, and what is in it (#546). */
  in_loose_arm?: true;
  /** #604: what is fitted to a weapon; `concealable` only when that ends it. */
  attachments?: string[];
  concealable?: false;
  /** The implant a weapon or a vial is in (#552), or the weapon an attachment is on (#604). */
  held_in?: string;
  /** #594: which way a weapon of a vehicle points. */
  faces?: Facing;
  /** What is in the magazine of a weapon (#522), e.g. "5 of 12, Basic Ammunition". */
  magazine?: string;
  /** #607: a weapon that is not of standard quality. */
  quality?: BoughtQuality;
  /** #587: the rooms of a craft that is built from them. */
  rooms?: number;
  /** #588: what is left of a vehicle, `20/35`; at 0 its `condition` is `destroyed`. */
  sdp?: string;
  /** #593: of a vehicle: its armor, its seats with the added ones, what it can tow, its glass, and its two switches. */
  sp?: string;
  seats?: number;
  tows_tons?: number;
  bulletproof_glass?: string;
  cloaked?: boolean;
  ejector_seats?: boolean;
  /** #595: tanks that are full, and strips that are in place. */
  nos_tanks_ready?: number;
  spike_strips_ready?: number;
  /** #598: what is special about an exotic weapon, as the app shows it; once per kind of weapon. */
  rules?: string;
  /** Arrows that were shot and are found again after the fight (#522). */
  fired?: true;
  /** The vial applied to a cyberweapon (#552). */
  coated_with?: string;
  /** Shot out of the hand or thrown, and not picked up yet (#521). */
  on_the_ground?: true;
  /** #526: somebody took it out of the character's hand. */
  taken_from_hand?: true;
}

type ProjectionRow = {
  id: string;
  item_name: string;
  item_key?: string | null;
  item_category: string;
  quantity: number;
  equipped: number;
  item_data: string;
  slot?: string | null;
  acquired_at?: string;
};

/** #598: characters of the rules of one exotic, and of all of them, in the GM's inventory. */
const EXOTIC_TEXT_MAX = 600;
const EXOTIC_TEXT_TOTAL = 4096;

/**
 * O2: Project inventory to GM-relevant fields only. item_data is a full JSON blob (up to 4KB per
 * item); the GM needs name/category/qty/equipped, not the raw item definition. Saves ~1,000-1,500
 * tokens per turn. Shield rows add their own current/max HP; item_data is never projected.
 * Cyberware (#288) is projected as equipped only when its install state is working; an installed
 * row that is not working is projected `equipped: false, inactive: true` plus its enum `inactive_reason` (#293); a
 * destroyed, shorted out (#555, also carried electronics, #601) or medical-grade row carries `condition` (#293).
 */
export function projectInventoryForGM(
  items: ReadonlyArray<ProjectionRow>,
  cyberwareLookup: CyberwareLookup,
  /** #522: the size of a weapon's magazine; null when it has none or nobody knows. */
  magazineSize: (row: { id: string; item_key: string }) => number | null = () => null,
  /** #598: what is special about an exotic, in plain words. */
  exoticLines: (row: { item_key: string }) => readonly string[] = () => [],
  /** #603: the battery pack in a weapon that runs on one. */
  batteryLeft: (row: { item_key: string; item_data: string }) => { left: number; shots: number } | null = () => null,
  /** #604: the live catalog row of an attachment. */
  attachment: (row: { item_key: string }) => unknown = () => undefined,
  /** #610: the worn Linear Frames, as they are now. */
  frames: readonly FrameView[] = [],
  /** #588: a vehicle as it is now, with what its upgrades do (#593); null for anything else. */
  vehicle: (row: { id: string }) => VehicleView | null = () => null,
): GMInventoryItem[] {
  const fitted = attachmentsByWeapon(items);
  const ammunition = items.map((i) => ({ ...i, item_key: i.item_key ?? '' }));
  const states = new Map<string, CyberwareState>(
    readCyberware(
      items.map(i => ({
        id: i.id, item_name: i.item_name, item_key: i.item_key ?? null, item_category: i.item_category, item_data: i.item_data, equipped: i.equipped, slot: i.slot ?? null, acquired_at: i.acquired_at,
      })),
      cyberwareLookup,
    ).map(s => [s.id, s]),
  );
  const onVehicles = upgradesByVehicle(ammunition); // #592
  const told = new Set<string>();
  let room = EXOTIC_TEXT_TOTAL;
  const rulesOf = (item_key: string): string | undefined => {
    if (told.has(item_key)) return undefined;
    told.add(item_key);
    const text = exoticLines({ item_key }).join('. ').slice(0, Math.min(EXOTIC_TEXT_MAX, room));
    room -= text.length;
    return text || undefined;
  };
  return items.map(({ id, item_name, item_category, quantity, equipped, slot, item_data, item_key }, index) => {
    const projected: GMInventoryItem = { item_name, item_category, quantity, equipped: equipped === 1 };
    if ((item_category === 'cyberware' ? equipped !== 1 : item_category === 'programs') && readLooseArm(item_data)) projected.in_loose_arm = true;
    if (item_category !== 'cyberware' && readShorted(parseJsonObject(item_data))) projected.condition = 'shorted out'; // #601
    const attachments = fitted.get(id) ?? [];
    if (attachments.length > 0) projected.attachments = attachments.map((a) => stripInvisible(a.item_name).slice(0, 100)); // also on a gun in the arm (#872)
    const place = deckPlace({ item_category, item_data }, items); // #865
    if (place) {
      projected.worn_in = stripInvisible(place.host.item_name).slice(0, 100);
      if (states.get(place.option.id)?.working !== true) projected.inactive = true;
    }
    if (item_category === 'cyberware') {
      const state = states.get(id);
      projected.equipped = state?.working === true;
      const host = state?.wornIn === undefined ? undefined : items.find((i) => i.id === state.wornIn); // #609
      if (host) projected.worn_in = stripInvisible(host.item_name).slice(0, 100);
      if ((equipped === 1 || host) && !projected.equipped) {
        projected.inactive = true;
        if (state?.inactiveReason !== undefined) projected.inactive_reason = state.inactiveReason;
      }
      if (state?.destroyed) projected.condition = 'destroyed';
      else if (state?.shorted) projected.condition = 'shorted out';
      else if (state?.medicalGrade) projected.condition = 'medical_grade';
      if (state?.shielded) projected.emp_shielded = true;
      const coat = coatedWith(item_data);
      if (coat !== null) projected.coated_with = coat;
      return projected;
    }
    const holder = states.get(heldIn(item_data) ?? '');
    if (holder) projected.held_in = stripInvisible(holder.name).slice(0, 100);
    const on = fittedOn({ id, item_category, item_data }, items);
    if (on) projected.held_in = stripInvisible(on.item_name).slice(0, 100);
    if (item_category === 'ammunition') {
      const weapon = items.find((i) => i.id === inWeapon(item_data));
      if (weapon) projected.held_in = stripInvisible(weapon.item_name).slice(0, 100);
      if (isFired(item_data)) projected.fired = true;
    }
    const coat = coatedWith(item_data);
    if (coat !== null) projected.coated_with = coat; // #600: on a blade
    const isWeapon = item_category === 'weapons' || item_category === 'weapon';
    const quality = isWeapon ? boughtQuality(parseJsonObject(item_data)) : undefined;
    if (quality) projected.quality = quality;
    const rooms = item_category === 'vehicles' ? roomsOf(item_data) : null;
    if (rooms !== null) projected.rooms = rooms;
    const ride = item_category === 'vehicles' ? vehicle({ id }) : null;
    if (ride) {
      projected.sdp = `${ride.sdp.current}/${ride.sdp.max}`;
      if (ride.destroyed) projected.condition = 'destroyed';
      if (ride.sp.max > 0) projected.sp = `${ride.sp.current}/${ride.sp.max}`; // #593
      if (ride.seats !== null) projected.seats = ride.seats;
      if (ride.tow_tons !== undefined) projected.tows_tons = ride.tow_tons;
      if (ride.glass) projected.bulletproof_glass = `${ride.glass.max} HP each window${((hit) => (hit ? `; ${hit}` : ''))(windowsText(ride.glass))}`;
      if (ride.cloak) projected.cloaked = ride.cloak.on;
      if (ride.kit?.nos) projected.nos_tanks_ready = ride.kit.nos.left;
      if (ride.kit?.strips) projected.spike_strips_ready = ride.kit.strips.left;
      if (ride.ejector_seats !== undefined) projected.ejector_seats = ride.ejector_seats;
    }
    if (item_category === 'vehicles') { // #592
      const upgrades = onVehicles.get(id) ?? [];
      if (upgrades.length > 0) projected.upgrades = countedNames(upgrades.map((u) => stripInvisible(u.item_name).slice(0, 100))).slice(0, MAX_PER_VEHICLE);
      if (isFamily(item_data)) projected.family_owned = true;
    }
    const rideOn = gunSeat(ammunition[index], ammunition)?.vehicle; // #594: a weapon on its mount too
    if (rideOn) projected.held_in = stripInvisible(rideOn.item_name).slice(0, 100);
    const facing = rideOn && item_category === 'gear' ? ownValue(parseJsonObject(item_data), FACING_KEY) : undefined;
    if (isFacing(facing)) projected.faces = facing;
    const rules = isWeapon && item_key ? rulesOf(item_key) : undefined;
    if (rules) projected.rules = rules;
    const frame = frames.find((f) => f.id === id);
    if (frame) projected.linear_frame = { body: frame.body, plugged_in: frame.working, ...(frame.problem === undefined ? {} : { problem: frame.problem }) };
    if (gloveSide({ item_category, equipped, slot, item_data }) !== null) projected.concealable = false; // #609 (Core PDF p.348)
    // A popup option is concealed with whatever is on its weapon (Core PDF p.366)
    if (!holder && attachments.some((a) => endsConcealment(attachment({ item_key: a.item_key ?? '' })))) projected.concealable = false;
    const size = (isWeapon || on || (rideOn && item_category === 'gear')) && item_key ? magazineSize({ id, item_key }) : null;
    if (size !== null) {
      const inside = loadedRows(ammunition, id);
      projected.magazine = inside.length === 0 ? `empty, holds ${size}` : `${inside.reduce((sum, r) => sum + roundsOf(r), 0)} of ${size}, ${ammoName(inside[0])}`;
    }
    const battery = isWeapon && item_key ? batteryLeft({ item_key, item_data }) : null;
    if (battery) projected.magazine = `${battery.left} of ${battery.shots} shots left in its battery pack`;
    if (equipped !== 1 && isDropped(parseJsonObject(item_data))) projected[ownValue(parseJsonObject(item_data), 'taken_by') === undefined ? 'on_the_ground' : 'taken_from_hand'] = true;
    const hp = shieldRowHp({ item_category, item_data });
    if (hp) projected.shield_hp = { current: hp.current, max: hp.max };
    return projected;
  });
}
