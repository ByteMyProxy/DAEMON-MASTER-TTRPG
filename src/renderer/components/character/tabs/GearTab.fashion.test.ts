// @vitest-environment jsdom
// #481: fashion bought at creation shows on the Gear tab; selling opens the sale (#621).
import { it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { GearTab } from './GearTab';
import { useInventoryStore } from '@/state/inventoryStore';
import { useCombatStore } from '@/state/combatStore';
import { useCampaignStore } from '@/state/campaignStore';
import { GUN_AMMO, GUN_ROWS, GUN_WEAPONS } from '@shared/data/__fixtures__/vehicleWeapons';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { FIT_ERRORS } from '@shared/data/attachments';
import { TWO_HANDED_WARNING } from '@shared/data/shields';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const container = document.createElement('div');
let root = createRoot(container);
afterEach(() => { act(() => { root.unmount(); }); root = createRoot(container); });

it('lists a fashion row, and Sell opens the sale of that row', async () => {
  const row = { character_id: 'c', item_data: '{}', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null };
  useInventoryStore.setState({
    items: [
      { ...row, id: '1', item_key: 'fashion:[EXAMPLE] Coat', item_name: '[EXAMPLE] Coat', item_category: 'fashion', quantity: 1, purchase_price: null },
      { ...row, id: '2', item_key: 'gear:[EXAMPLE] Lamp', item_name: '[EXAMPLE] Lamp', item_category: 'gear', quantity: 3, purchase_price: 20 },
    ],
    fetchInventory: async () => {},
  } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  expect(container.textContent).toContain('[EXAMPLE] Coat');
  const sell = [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Sell');
  expect(sell).toHaveLength(2);
  await act(async () => { sell[1].click(); });
  expect(document.querySelector('[role=dialog]')!.textContent).toMatch(/^Sell \[EXAMPLE\] (Coat|Lamp)/);
});

it('an equip warns about hands and reads the combat status of this character again (#520)', async () => {
  const fetchStatus = vi.fn(async () => undefined);
  const setEquipped = vi.fn(async () => ['two_handed_weapon']);
  const row = { character_id: 'c', item_data: '{}', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, quantity: 1, purchase_price: null };
  useInventoryStore.setState({ items: [{ ...row, id: '1', item_key: 'weapons:[EXAMPLE] pole', item_name: '[EXAMPLE] Pole', item_category: 'weapons' }], fetchInventory: async () => {}, setEquipped } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  const equip = () => act(async () => { [...container.querySelectorAll('button')].find((b) => /equip/i.test(b.textContent ?? '') || /equip/i.test(b.title))!.click(); });
  useCombatStore.setState({ status: { inventory_character_id: 'someone else' }, statusFor: 'camp', fetchStatus, fetchEncounter: async () => undefined } as never);
  await equip();
  expect(setEquipped).toHaveBeenCalledWith('c', '1', true, undefined);
  expect(container.textContent).toContain(TWO_HANDED_WARNING);
  expect(fetchStatus).not.toHaveBeenCalled();
  useCombatStore.setState({ status: { inventory_character_id: 'c' } } as never);
  await equip();
  expect(fetchStatus).toHaveBeenCalledWith('camp');
});

it('what lies on the ground is picked up here; without an Action left the reason is shown (#521)', async () => {
  const setEquipped = vi.fn(async () => { throw new Error('No Action left'); });
  const [fetchStatus, fetchEncounter] = [vi.fn(async () => undefined), vi.fn(async () => undefined)];
  const row = { character_id: 'c', item_data: '{"dropped":true}', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, quantity: 1, purchase_price: null };
  useInventoryStore.setState({ items: [{ ...row, id: '1', item_key: 'weapons:[EXAMPLE] pole', item_name: '[EXAMPLE] Pole', item_category: 'weapons' }], fetchInventory: async () => {}, setEquipped } as never);
  useCombatStore.setState({ status: { inventory_character_id: 'c' }, statusFor: 'camp', fetchStatus, fetchEncounter } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  expect(container.textContent).toContain('(on the ground)');
  await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === 'Pick up')!.click(); });
  expect(setEquipped).toHaveBeenCalledWith('c', '1', true, undefined);
  expect(container.textContent).toContain('No Action left');
  expect(fetchEncounter).toHaveBeenCalledWith('camp');
});

it('a gun says what is loaded and offers to reload; loaded and shot ammunition is not sold (#522)', async () => {
  setCatalogSnapshot({
    weapons: [{ name: '[EXAMPLE] Popper', type: 'ranged', damage: '2d6', rof: 2, magazine: 6, cost: 10, skill: 'Handgun', concealable: true, availability: 'cheap', ammo_type: 'bullet', description: '[EXAMPLE]' }],
    ammunition: [{ name: '[EXAMPLE] Pellets', cost: 10, cost_unit: 'per_10_units', availability: 'cheap', compatible_ammo_types: ['bullet'], effect: '[EXAMPLE]' }],
  } as never);
  const row = { character_id: 'c', item_data: '{}', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, purchase_price: 1, quantity: 1 };
  const pellets = (id: string, data: object, quantity: number) =>
    ({ ...row, id, quantity, item_key: 'ammunition:[example] pellets', item_name: '[EXAMPLE] Pellets', item_category: 'ammunition', item_data: JSON.stringify({ ammo_type: 'bullet', rounds_per_unit: 1, ...data }) });
  useInventoryStore.setState({
    items: [
      { ...row, id: 'g', item_key: 'weapons:[example] popper', item_name: '[EXAMPLE] Popper', item_category: 'weapons', equipped: 1 },
      pellets('in', { in_weapon: 'g' }, 2), pellets('shot', { fired: true }, 1), pellets('loose', {}, 7),
    ],
    fetchInventory: async () => {},
  } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  expect(container.textContent).toContain('2/6 [EXAMPLE] Pellets');
  expect(container.textContent).toContain('In [EXAMPLE] Popper');
  expect(container.textContent).toContain('found again after the fight');
  expect([...container.querySelectorAll('button')].map((b) => b.textContent).filter((t) => t === 'Sell')).toHaveLength(2); // the gun and the loose ones
  await act(async () => { [...container.querySelectorAll('span')].find((e) => e.textContent === '[EXAMPLE] Popper')!.click(); });
  expect(container.textContent).toContain('Magazine: 2 of 6');
  expect(container.textContent).toContain('Attachments: 0 of 3 slots'); // #604
  expect(container.querySelector('select[aria-label="Ammunition to reload with"]')!.textContent).toBe('[EXAMPLE] Pellets (7)');
});

it('a vial goes on a Light Melee Weapon, and comes off when the 30 minutes are over (#600)', async () => {
  const melee = (name: string, melee_class: string) => ({ name, type: 'melee', damage: '1d6', rof: 2, cost: 10, skill: 'Melee Weapon', concealable: true, availability: 'cheap', melee_class, description: '[EXAMPLE]' });
  setCatalogSnapshot({ weapons: [melee('[EXAMPLE] Pin', 'light'), melee('[EXAMPLE] Bar', 'heavy')] } as never);
  const coatWeapon = vi.fn(async (): Promise<void> => { throw new Error('No Action left'); });
  const base = { character_id: 'c', item_data: '{}', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, quantity: 1, purchase_price: null };
  const of = (id: string, category: string, name: string, more: object = {}) => ({ ...base, id, item_key: `${category}:${name}`, item_name: name, item_category: category, ...more });
  const items = (coat: string) => [of('1', 'weapons', '[EXAMPLE] Pin', { item_data: coat }), of('2', 'weapons', '[EXAMPLE] Bar'), of('3', 'gear', 'Vial of Poison', { quantity: 2 })];
  useInventoryStore.setState({ items: items('{}'), fetchInventory: async () => {}, coatWeapon } as never);
  useCombatStore.setState({ status: null, statusFor: null } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  const press = (label: string) => act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === label)!.click(); });
  const open = (name: string) => act(async () => { [...container.querySelectorAll('span')].find((e) => e.textContent === name)!.click(); });
  await open('[EXAMPLE] Bar');
  expect(container.querySelector('[aria-label="Vial to coat it with"]')).toBeNull();
  await open('[EXAMPLE] Pin');
  await press('Coat (uses it up)');
  expect(coatWeapon).toHaveBeenCalledWith('c', '1', '3');
  expect(container.querySelector('[role=alert]')!.textContent).toBe('No Action left');
  await act(async () => { useInventoryStore.setState({ items: items('{"coated_with":"Vial of Poison"}') } as never); });
  expect(container.textContent).toContain('Vial of Poison is on it');
  await press('30 minutes are over');
  expect(coatWeapon).toHaveBeenLastCalledWith('c', '1', null);
});

it('sets the biometric key of a weapon that has one, and says how far a reload is (#602)', async () => {
  const exotic = (name: string, more: object) => ({ name, type: 'exotic', damage: '3d6', rof: 1, cost: 10, availability: 'cheap', description: '[EXAMPLE]', ...more });
  setCatalogSnapshot({ weapons: [
    exotic('[EXAMPLE] Key Blade', { skill: 'Melee Weapon', melee_class: 'heavy', exotic_rules: { ignores_sp_below: 7, needs_key: true } }),
    exotic('[EXAMPLE] Rail', { skill: 'Shoulder Arms', magazine: 1, ammo_type: 'rifle', exotic_rules: { ignores_sp_below: 11, reload_actions: 2 } }),
  ] } as never);
  const setWeaponKey = vi.fn(async () => undefined);
  const base = { character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', equipped: 1, slot: null, quantity: 1, purchase_price: null, item_category: 'weapons' };
  const items = (key: string) => [
    { ...base, id: '1', item_key: 'weapons:[EXAMPLE] Key Blade', item_name: '[EXAMPLE] Key Blade', item_data: key },
    { ...base, id: '2', item_key: 'weapons:[EXAMPLE] Rail', item_name: '[EXAMPLE] Rail', item_data: '{}' },
  ];
  useInventoryStore.setState({ items: items('{}'), fetchInventory: async () => {}, setWeaponKey } as never);
  useCombatStore.setState({ status: { inventory_character_id: 'c', weapons: [{ inventory_id: '2', reload: { done: 1, of: 2, with: 'Basic' } }] }, statusFor: null } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label);
  const open = (name: string) => act(async () => { [...container.querySelectorAll('span')].find((e) => e.textContent === name)!.click(); });
  await open('[EXAMPLE] Rail');
  expect(container.textContent).toContain('Reload begun with Basic');
  expect(button('Set the key')).toBeUndefined();
  await open('[EXAMPLE] Key Blade');
  await act(async () => { button('Set the key')!.click(); });
  expect(setWeaponKey).toHaveBeenCalledWith('c', '1', true);
  await act(async () => { useInventoryStore.setState({ items: items('{"biometric_key":true}') } as never); });
  expect(container.textContent).toContain('Its biometric key is set to this character');
  await act(async () => { button('Clear the key')!.click(); });
  expect(setWeaponKey).toHaveBeenLastCalledWith('c', '1', false);
});

it('shows the battery pack of a weapon and changes it for the spare one (#603)', async () => {
  setCatalogSnapshot({ weapons: [{ name: '[EXAMPLE] Zapper', type: 'exotic', damage: '3d6', rof: 1, cost: 10, availability: 'cheap', description: '[EXAMPLE]', skill: 'Handgun', exotic_rules: { battery: { shots: 8, hours: 1, cost: 50 } } }] } as never);
  const reloadWeapon = vi.fn(async () => undefined);
  const base = { character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', equipped: 1, slot: null, quantity: 1, purchase_price: null };
  useInventoryStore.setState({ items: [
    { ...base, id: '1', item_category: 'weapons', item_key: 'weapons:[example] zapper', item_name: '[EXAMPLE] Zapper', item_data: '{"battery_used":6}' },
    { ...base, id: '2', equipped: 0, item_category: 'gear', item_key: 'gear:battery pack ([example] zapper)', item_name: 'Battery Pack ([EXAMPLE] Zapper)', item_data: '{"battery_used":1}' },
  ], fetchInventory: async () => {}, reloadWeapon } as never);
  useCombatStore.setState({ status: null, statusFor: null } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  for (const charge of ['2/8 shots', '7/8 shots']) expect(container.textContent).toContain(charge); // the weapon and the spare one
  await act(async () => { [...container.querySelectorAll('span')].find((e) => e.textContent === '[EXAMPLE] Zapper')!.click(); });
  expect(container.textContent).toContain('Battery pack: 2 of 8 shots');
  await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === 'Change the pack')!.click(); });
  expect(reloadWeapon).toHaveBeenCalledWith('c', '1', '2');
});

it('an attachment is fitted in the details of a weapon, which says what it changes (#604)', async () => {
  const all = ['All Non-Exotic Ranged Weapons'];
  const part = (name: string, more: object = {}) => ({ name, cost: 10, availability: 'cheap', slot_cost: 1, eligible_weapons: all, prevents_concealment: false, effect: '[EXAMPLE]', ...more });
  setCatalogSnapshot({
    weapons: [{ name: 'Popper', type: 'ranged', damage: '2d6', rof: 2, magazine: 6, cost: 10, skill: 'Handgun', concealable: true, availability: 'cheap', ammo_type: 'bullet', description: '[EXAMPLE]' }],
    'weapon-attachments': [
      part('Long Clip', { prevents_concealment: true, effect: '[EXAMPLE] equal to its Extended entry on the Clip Chart', clip_sizes: [{ weapon: 'Popper', size: 11 }] }), part('Glass', { effect: 'Installing or uninstalling it takes an hour.' }),
      part('Blade', { eligible_weapons: [`${all[0]} fired with the Shoulder Arms Skill`] }),
    ],
  } as never);
  const changeAttachment = vi.fn(async () => 1);
  const refreshFight = vi.fn(async () => undefined);
  useCampaignStore.setState({ activeCampaign: { id: 'camp' } } as never);
  const row = { character_id: 'c', item_data: '{}', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, purchase_price: 1, quantity: 1 };
  const of = (id: string, category: string, name: string, data: object = {}) => ({ ...row, id, item_key: `${category}:${name.toLowerCase()}`, item_name: name, item_category: category, item_data: JSON.stringify(data) });
  useInventoryStore.setState({
    items: [of('g', 'weapons', 'Popper'), of('1', 'weapon-attachments', 'Long Clip', { attached_to: 'g' }), of('2', 'weapon-attachments', 'Glass'), of('3', 'weapon-attachments', 'Blade')],
    fetchInventory: async () => {}, changeAttachment,
  } as never);
  useCombatStore.setState({ status: null, statusFor: null, refreshFight } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c', campaignId: 'camp' })); });
  const button = (label: string) => [...container.querySelectorAll('button')].filter((b) => b.textContent === label);
  expect(container.textContent).toContain('On Popper');
  expect(button('Sell')).toHaveLength(3); // not the one that is on the gun
  expect(container.textContent).toContain('0/11 empty');
  await act(async () => { [...container.querySelectorAll('span')].find((e) => e.textContent === 'Popper')!.click(); });
  expect(container.textContent).toContain('Attachments: 1 of 3 slots');
  expect(container.textContent).toContain('No, with what is on it');
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Attachment to fit"]')!;
  const pick = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(button('Fit')[0].disabled).toBe(true);
  await pick('3');
  expect(container.textContent).toContain(FIT_ERRORS.NOT_MADE_FOR);
  expect(button('Fit')[0].disabled).toBe(true);
  await pick('2');
  await act(async () => { button('Fit (1 hour)')[0].click(); }); // #605
  expect(changeAttachment).toHaveBeenLastCalledWith('c', 'g', 'attach', '2');
  expect(refreshFight).toHaveBeenCalledWith('camp'); // the hour has passed: also without a combat status on screen
  changeAttachment.mockRejectedValueOnce(new Error('Not now') as never);
  await act(async () => { button('Take off')[0].click(); });
  expect(changeAttachment).toHaveBeenLastCalledWith('c', 'g', 'detach', '1');
  expect(container.querySelector('[role=alert]')!.textContent).toBe('Not now');
});

it('an underbarrel has its magazine on its own row, unless its gun is on the ground (#606)', async () => {
  const effect = 'When wielded in two hands, the weapon can also be used as a Thumper, with only 2 shots in its magazine.';
  setCatalogSnapshot({
    weapons: [
      { name: 'Popper', type: 'ranged', damage: '2d6', rof: 2, magazine: 6, cost: 10, skill: 'Shoulder Arms', concealable: true, availability: 'cheap', ammo_type: 'rifle', description: '[EXAMPLE]' },
      { name: 'Thumper', type: 'ranged', damage: '4d6', rof: 1, magazine: 9, cost: 10, skill: 'Heavy Weapons', concealable: false, availability: 'cheap', ammo_type: 'grenade', description: '[EXAMPLE]' },
    ],
    ammunition: [{ name: 'Boom', cost: 10, cost_unit: 'per_unit', availability: 'cheap', compatible_ammo_types: ['grenade'], effect: '[EXAMPLE]' }],
    'weapon-attachments': [{ name: 'Under', cost: 10, availability: 'cheap', slot_cost: 2, eligible_weapons: [], prevents_concealment: true, effect }],
  } as never);
  const reloadWeapon = vi.fn(async () => ({ loaded: true }));
  const row = { character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, purchase_price: 1, quantity: 1 };
  const of = (id: string, category: string, name: string, data: object = {}, more: object = {}) => ({ ...row, id, item_key: `${category}:${name.toLowerCase()}`, item_name: name, item_category: category, item_data: JSON.stringify(data), ...more });
  const show = async (gunData: object, under: object, equipped = 1) => {
    act(() => { root.unmount(); });
    root = createRoot(container);
    useInventoryStore.setState({
      items: [of('g', 'weapons', 'Popper', gunData, { equipped }), of('u', 'weapon-attachments', 'Under', { attached_to: 'g' }, under), of('in', 'ammunition', 'Boom', { ammo_type: 'grenade', rounds_per_unit: 1, in_weapon: 'u' }), of('b', 'ammunition', 'Boom', { ammo_type: 'grenade', rounds_per_unit: 1 }, { quantity: 4 })],
      fetchInventory: async () => {}, reloadWeapon,
    } as never);
    useCombatStore.setState({ status: null, statusFor: null } as never);
    const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
    await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
    await act(async () => { [...container.querySelectorAll('span')].find((e) => e.textContent === ((under as { item_name?: string }).item_name ?? 'Under'))!.click(); });
  };
  const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label);
  await show({}, {});
  expect(container.textContent).toContain('1/2 Boom');
  expect(container.textContent).toContain('In Under');
  await act(async () => { button('Reload')!.click(); });
  expect(reloadWeapon).toHaveBeenLastCalledWith('c', 'u', 'b');
  await show({ dropped: true }, {}, 0);
  expect([button('Reload'), button('Unload')]).toEqual([undefined, undefined]);
  // The catalog no longer knows it: what is in it can still come out
  await show({}, { item_key: 'weapon-attachments:gone', item_name: 'Gone' });
  expect(button('Reload')).toBeUndefined();
  await act(async () => { button('Unload')!.click(); });
  expect(reloadWeapon).toHaveBeenLastCalledWith('c', 'u', null);
});

it('a vehicle shows its rooms and is not worn (#587)', async () => {
  const row = { character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, purchase_price: 60, quantity: 1 };
  useInventoryStore.setState({ items: [{ ...row, id: '1', item_key: 'vehicles:raft house', item_name: 'Raft House', item_category: 'vehicles', item_data: '{"per_room":true,"rooms":2}' }], fetchInventory: async () => {} } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  expect(container.textContent).toContain('VehicleRaft House (2 rooms)');
  expect([...container.querySelectorAll('button')].some((b) => /^equip$/i.test(b.textContent ?? ''))).toBe(false);
});

it('a vehicle shows what is left of it (#588)', async () => {
  setCatalogSnapshot({ vehicles: [{ name: '[EXAMPLE] Old Cart', category: 'Ground Vehicle', cost: 10, availability: 'cheap', sdp: 9 }] } as never);
  const row = { character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, purchase_price: 60, quantity: 1, item_category: 'vehicles', item_key: 'vehicles:example' };
  useInventoryStore.setState({ items: [
    { ...row, id: '1', item_name: '[EXAMPLE] Bike', item_data: '{"sdp":12,"current_sdp":5}' },
    { ...row, id: '2', item_name: '[EXAMPLE] Wreck', item_data: '{"sdp":12,"current_sdp":0}' },
    { ...row, id: '3', item_name: '[EXAMPLE] Old Cart', item_data: '{"current_sdp":8}' }, // its SDP is only in the live row
  ], fetchInventory: async () => {} } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  expect(container.textContent).toContain('SDP 5/12, Major Damage');
  expect(container.textContent).toContain('SDP 8/9, Minor Damage');
  expect(container.textContent).toContain('SDP 0/12, Destroyed: cannot move, no cover');
});

it('an onboard weapon has its magazine on its own row, and a weapon on a mount says where it is (#594)', async () => {
  setCatalogSnapshot({ weapons: GUN_WEAPONS, ammunition: GUN_AMMO, economy: [...GUN_ROWS] } as never);
  const reloadWeapon = vi.fn(async () => ({ loaded: true }));
  const of = (id: string, category: string, name: string, data: object = {}) => ({
    character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null, purchase_price: 1, quantity: 1, id, item_key: `${category}:${name.toLowerCase()}`, item_name: name, item_category: category, item_data: JSON.stringify(data),
  });
  useInventoryStore.setState({
    items: [of('v', 'vehicles', 'Tin Car'), of('h', 'gear', 'Hood Burster', { on_vehicle: 'v' }), of('r', 'gear', 'Roof Ring', { on_vehicle: 'v' }), of('g', 'weapons', 'Tin Rifle', { on_mount: 'r' }), of('b', 'ammunition', 'Basic Ammunition', { ammo_type: 'rifle', rounds_per_unit: 10 })],
    fetchInventory: async () => {}, reloadWeapon,
  } as never);
  useCombatStore.setState({ status: null, statusFor: null } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  expect(container.textContent).toContain('0/24 empty');
  expect(container.textContent!.match(/On Tin Car/g)).toHaveLength(3);
  expect(container.querySelector('[title="Equip"]')).toBeNull();
  await act(async () => { [...container.querySelectorAll('span')].find((e) => e.textContent === 'Hood Burster')!.click(); });
  await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === 'Reload')!.click(); });
  expect(reloadWeapon).toHaveBeenCalledWith('c', 'h', 'b');
});
