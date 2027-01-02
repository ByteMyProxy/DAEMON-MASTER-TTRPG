/**
 * Stored inventory item_data helpers shared by the Market checkout and the creation seed (#473: moved out of
 * InventoryService so the pure creation resolve can build the same rows).
 */

/** SEC: 4 KiB cap on the item_data JSON snapshot per inventory row (T4). */
export const MAX_ITEM_DATA_BYTES = 4096;

const encoder = new TextEncoder();

export function exceedsItemDataCap(json: string): boolean {
  return encoder.encode(json).length > MAX_ITEM_DATA_BYTES;
}

/**
 * Catalog item JSON without the server-only keys `current_hp` (#286), `hl_install` and `humanity_cost` (#292, S4),
 * `destroyed` and `medical_grade` (#293), `current_sp` and the legacy snapshot keys `head_sp`/`body_sp` (#270), and what
 * is installed on which cyberdeck (`installed_on`, `deck_job`, `in_cyberarm`, #567; `in_option`, #865; `saved_on`, `locked_to`, #571), and an open repair (`repair_job`, #495),
 * that the GM gave it (`gm_granted`, #498), and what was paid for or is in a Cyberarm that is off (`hl_paid`, `active`, `loose_arm`, #546),
 * and the Skill a chip was made for (`chip_skill`, #550), and which implant an item is in and what is on the fangs
 * (`in_cyberware`, `coated_with`, #552), and that an option has brought its own shield (`came_with`, #553), and that a piece
 * is shorted out (`shorted`, #555), and that it is on the ground or in somebody else's hands (`dropped`, #521; `taken_by`, #526), in a magazine or shot (`in_weapon`, `fired`, #522),
 * and the charges left in a Cryopump and that a device was shot to pieces (`stasis_charges`, `stasis_broken`, #540),
 * and that a weapon is jammed (`jammed`, #470) and how many rounds a purchase holds (`rounds_per_unit`, #474; the caller sets it).
 * and that its biometric key is set and a reload has begun (`biometric_key`, `reload_started`, #602).
 * and what was shot out of its battery pack (`battery_used`, #603).
 * and which weapon an attachment is on (`attached_to`, #604).
 * and what is worn that a piece of cyberware is in (`worn_in`, #609).
 * how many rooms a craft was bought with (`rooms`, #587; the caller sets it), and what is left of a vehicle (`current_sdp`, #588),
 * and which vehicle an upgrade is on and that an item belongs to the Nomad Family (`on_vehicle`, `family`, #592).
 * and what the windows of a vehicle have lost and its two switches (`windows`, `ejector_seats`, `cloaked`, #593),
 * and where an onboard weapon points and which mount a weapon is on (`facing`, `on_mount`, #594).
 * An exotic weapon's rules (`exotic_rules`, #598) and the Clip Chart of a magazine (`clip_sizes`, #604) are left out too: they are read from the live row only.
 * Strips from a copy: the catalog object is never mutated.
 */
export function catalogItemJson(item: Record<string, unknown>): string {
  const {
    current_hp: _hp, current_sdp: _sdp, on_vehicle: _vehicle, family: _family, hl_install: _hl, humanity_cost: _cost, destroyed: _destroyed, medical_grade: _medical,
    current_sp: _currentSp, head_sp: _headSp, body_sp: _bodySp,
    installed_on: _deck, deck_job: _job, in_cyberarm: _arm, in_option: _option, saved_on: _saved, locked_to: _owner,
    repair_job: _repair, gm_granted: _granted, hl_paid: _paid, active: _active, loose_arm: _loose, chip_skill: _chip,
    in_cyberware: _holder, coated_with: _coat, came_with: _came, shorted: _shorted, dropped: _dropped, taken_by: _taker, in_weapon: _weapon, fired: _fired, stasis_charges: _charges, stasis_broken: _wreck, jammed: _jam, rounds_per_unit: _rounds, exotic_rules: _rules,
    biometric_key: _key, reload_started: _reload, battery_used: _battery, attached_to: _gun, worn_in: _host, clip_sizes: _clip, rooms: _craft, windows: _windows, ejector_seats: _eject, cloaked: _cloak, facing: _facing, on_mount: _mount, nos_hours: _nos, strip_used: _strip, ...clean
  } = item;
  return JSON.stringify(clean);
}
