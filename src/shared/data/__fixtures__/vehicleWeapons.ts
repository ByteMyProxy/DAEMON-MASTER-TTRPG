/** #594: invented weapon upgrades and weapons; of the book's wording only what the reader looks for. */
import type { VehicleUpgradeRow } from '../../types/gamedata.js';

export const GUN_TEXTS = {
  burst: 'A Tin Rifle with 24 rounds only capable of using Autofire that you can mount front-facing on the exterior. [EXAMPLE]',
  tube: 'A Tin Rocket Launcher with a drum of two rockets you can mount front-facing on the exterior. [EXAMPLE]',
  fire: 'A Tin Torch you can mount front, side, or back facing on the exterior. [EXAMPLE]',
  blade: 'A Great Fan you can mount front, side, or back facing on the exterior. [EXAMPLE]',
  mount: "[EXAMPLE] This upgrade transforms one of the vehicle's seats into a swiveling mount for any two-handed ranged weapon. [EXAMPLE] include with it a Tin Coil, Tin \"Mule\" Pipe, or Lost Gun as a gift.",
} as const;

const row = (name: string, description: string, more: Partial<VehicleUpgradeRow> = {}): VehicleUpgradeRow =>
  ({ name, kind: 'vehicle-upgrade', rank: 1, fits: ['all'], cost: 1000, availability: 'very_expensive', description, ...more });
export const GUN_ROWS: readonly VehicleUpgradeRow[] = [
  row('Hood Burster', GUN_TEXTS.burst), row('Hood Tube', GUN_TEXTS.tube, { repeat: {} }), row('Hood Torch', GUN_TEXTS.fire), row('Hood Blade', GUN_TEXTS.blade),
  row('Roof Ring', GUN_TEXTS.mount, { repeat: {} }), row('Tin Horn', '[EXAMPLE] A horn.'),
];

const weapon = (name: string, more: object) => ({ name, type: 'ranged', damage: '3d6', rof: 1, cost: 20, skill: 'Shoulder Arms', hands: 2, concealable: false, availability: 'cheap', description: '[EXAMPLE]', ...more });
export const GUN_WEAPONS = [
  weapon('Tin Rifle', { ammo_type: 'rifle', magazine: 20, alt_fire: { autofire: 3, suppressive_fire: true } }),
  weapon('Tin Rocket Launcher', { damage: '6d6', skill: 'Heavy Weapons', ammo_type: 'rocket', magazine: 1 }),
  weapon('Tin Torch', { type: 'exotic', damage: '2d6', skill: 'Heavy Weapons', ammo_type: 'shell', magazine: 3, alt_fire: { shotgun_shell: true }, exotic_rules: { loads: { type: 'shell', only: 'any' }, no_aimed: true } }),
  { ...weapon('Great Fan', { type: 'melee', damage: '4d6', skill: 'Melee Weapon', melee_class: 'very_heavy' }) },
  weapon('Tin Pistol', { damage: '2d6', rof: 2, skill: 'Handgun', hands: 1, ammo_type: 'heavy_pistol', magazine: 8 }),
  weapon('Tin Coil', { type: 'exotic', damage: '5d6', skill: 'Heavy Weapons', ammo_type: 'rifle', magazine: 4, quality: 'average', exotic_rules: { min_body: 11, mountable: true, reload_actions: 2 } }),
  weapon('Tin "Mule" Pipe', { type: 'exotic', damage: '5d6', skill: 'Heavy Weapons', ammo_type: 'rocket', magazine: 2, quality: 'average', exotic_rules: { min_body: 11, mountable: true, loads: { type: 'rocket', only: 'any' } } }),
];
const ammo = (name: string, type: string, cost_unit: string, effect = '[EXAMPLE] Nothing special.') => ({ name, cost: 10, cost_unit, availability: 'cheap', compatible_ammo_types: [type], effect });
export const GUN_AMMO = [
  ammo('Basic Ammunition', 'bullet', 'per_10_units'), ammo('Tin Rockets', 'rocket', 'per_unit'), ammo('Tin Shells', 'shell', 'per_10_units'),
  ammo('Armor-Piercing Tin', 'bullet', 'per_10_units', '[EXAMPLE] Damage that gets through will ablate armor by 2 instead of 1.'),
];
