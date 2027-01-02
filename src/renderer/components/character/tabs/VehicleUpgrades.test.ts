// @vitest-environment jsdom
// #592: fitting upgrades and drawing from the Family Motorpool on the sheet, and what a vehicle with upgrades is called and worth. Invented data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MotorpoolPanel, VehicleUpgradeLine } from './VehicleUpgrades';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { canLeave, salePrice, saleTitle } from '@shared/rules/selling';
import { UPGRADE_ERRORS } from '@shared/data/vehicleUpgrades';
import { DEFENCE_ROWS } from '@shared/data/__fixtures__/vehicleDefences';
import { DRIVING_ROWS } from '@shared/data/__fixtures__/drivingUpgrades';
import { GUN_ROWS, GUN_WEAPONS } from '@shared/data/__fixtures__/vehicleWeapons';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const container = document.createElement('div');
document.body.appendChild(container);
let root = createRoot(container);
afterEach(() => { act(() => { root.unmount(); }); root = createRoot(container); vi.restoreAllMocks(); });

const CAR = { name: 'Tin Groundcar', category: 'Ground Vehicle', cost: 500, availability: 'luxury', description: '[EXAMPLE]' };
const upgrade = (name: string, rank: number, more: object = {}) => ({ name, kind: 'vehicle-upgrade', rank, fits: ['all'], cost: 1000, availability: 'very_expensive', description: '[EXAMPLE]', ...more });
beforeEach(() => setCatalogSnapshot({
  vehicles: [CAR],
  economy: [{ name: 'a', kind: 'motorpool', from: 1, to: 3, vehicles: ['Tin Groundcar', 'Ghost'] }, { name: 'b', kind: 'motorpool', from: 4, to: 10, vehicles: ['Tin Yacht'] }, upgrade('Horn', 1, { repeat: {} }), upgrade('Sail', 1, { fits: ['sea'] }), upgrade('Crane', 6)],
} as never));

const row = (id: string, item_category: string, item_name: string, data: object = {}) =>
  ({ character_id: 'c', acquired_at: '2026-01-01T00:00:00Z', quantity: 1, purchase_price: null, id, item_category, item_name, item_key: `${item_category}:${item_name.toLowerCase()}`, item_data: JSON.stringify(data), equipped: 0, slot: null });
const nomad = { name: '[EXAMPLE] Vex', role: 'Nomad', role_ability_rank: 3 } as unknown as CyberpunkCharacter;
const solo = { ...nomad, role: 'Solo' } as CyberpunkCharacter;
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text);
const click = (text: string) => act(async () => { button(text)!.click(); });
const show = async (items: unknown[], what: ReactElement) => {
  useInventoryStore.setState({ characterId: 'c', items, balance: 500, fetchInventory: async () => {} } as never);
  useCombatStore.setState({ status: null, statusFor: null } as never);
  await act(async () => { root.render(what); });
};
const line = (vehicle: ReturnType<typeof row>, character: CyberpunkCharacter, disabled = false) => createElement(VehicleUpgradeLine, { vehicle: vehicle as never, entry: CAR as never, character, disabled });
const pick = (value: string) => act(async () => {
  const s = container.querySelector('select')!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(s, value);
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
const post = () => vi.spyOn(apiClient, 'post').mockResolvedValue({} as never);

it('fits an owned upgrade after it was confirmed, and says why one does not fit', async () => {
  const send = post();
  const car = row('v', 'vehicles', 'Tin Groundcar');
  await show([car, row('h', 'gear', 'Horn'), row('s', 'gear', 'Sail'), row('o', 'gear', 'Horn', { on_vehicle: 'v' })], line(car, solo));
  expect(container.textContent).toContain('groundcar. Upgrades: Horn');
  expect([...container.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Choose an upgrade', 'Horn', 'Sail']); // neither the fitted one nor the Family's
  await pick('s');
  expect(container.textContent).toContain(UPGRADE_ERRORS.WRONG_CLASS);
  expect(button('Fit')).toBeUndefined();
  await pick('h');
  await click('Fit');
  expect(send).not.toHaveBeenCalled();
  expect(container.textContent).toContain('It stays on this vehicle for good.');
  await click('Fit it');
  expect(send).toHaveBeenCalledWith('/api/inventory/c/vehicles/v/upgrade', { item_id: 'h' });
});

it('offers the Family\'s upgrades on a vehicle of the Family only, by Moto rank', async () => {
  const send = post();
  const car = row('v', 'vehicles', 'Tin Groundcar', { family: true });
  await show([car], line(car, nomad));
  expect(container.textContent).toContain('lent by the Nomad Family');
  await pick('family:Crane');
  expect(container.textContent).toContain(UPGRADE_ERRORS.RANK);
  await pick('family:Horn');
  await click('Fit');
  expect(container.textContent).toContain('uses up one Moto pick');
  await click('Fit it');
  expect(send).toHaveBeenCalledWith('/api/inventory/c/vehicles/v/upgrade', { family: 'Horn' });
  const own = row('v', 'vehicles', 'Tin Groundcar');
  await show([own], line(own, nomad));
  expect(container.querySelector('select')).toBeNull();
});

it('a refusal is shown', async () => {
  vi.spyOn(apiClient, 'post').mockRejectedValue(new Error(UPGRADE_ERRORS.REPEAT));
  const car = row('v', 'vehicles', 'Tin Groundcar');
  await show([car, row('h', 'gear', 'Horn')], line(car, solo));
  await pick('h');
  await click('Fit');
  await click('Fit it');
  expect(container.querySelector('[role="alert"]')!.textContent).toBe(UPGRADE_ERRORS.REPEAT);
});

it('the motorpool: picks left, ranks, what the catalog does not know; nothing for another Role', async () => {
  const send = post();
  const panel = (character: CyberpunkCharacter) => createElement(MotorpoolPanel, { character, characterId: 'c' });
  await show([], panel(solo));
  expect(container.textContent).toBe('');
  await show([row('v', 'vehicles', 'Tin Groundcar', { family: true })], panel(nomad));
  expect(container.textContent).toContain('2 of 3 picks left');
  expect(container.textContent).toContain('from Moto Rank 4');
  expect(container.textContent).toContain(UPGRADE_ERRORS.NO_VEHICLE);
  await click('Take');
  expect(send).not.toHaveBeenCalled();
  await click('Take it');
  expect(send).toHaveBeenCalledWith('/api/inventory/c/motorpool', { vehicle: 'Tin Groundcar' });
  await show([1, 2, 3].map((n) => row(`v${n}`, 'vehicles', 'Tin Groundcar', { family: true })), panel(nomad));
  expect(button('Take')!.disabled).toBe(true);
});

it('a vehicle goes with its upgrades, by name and price; fitted and lent ones do not go alone', () => {
  const rows = [row('v', 'vehicles', 'Tin Groundcar'), row('a', 'gear', 'Horn', { on_vehicle: 'v' }), row('b', 'gear', 'Crane', { on_vehicle: 'v' }), row('f', 'vehicles', 'Tin Groundcar', { family: true }), row('l', 'gear', 'Horn')];
  expect(rows.map((r) => saleTitle(r, rows))).toEqual(['Tin Groundcar with 2 upgrades', 'Horn', 'Crane', 'Tin Groundcar', 'Horn']);
  expect([salePrice(rows[0], rows, () => 7), salePrice(rows[0], rows, (r) => (r.id === 'b' ? null : 7)), salePrice(rows[4], rows, () => 7)]).toEqual([21, null, 7]);
  expect(rows.filter((r) => canLeave(r, rows)).map((r) => r.id)).toEqual(['v', 'l']);
});

it('#593: what the upgrades do to the vehicle, and its two switches', async () => {
  setCatalogSnapshot({ vehicles: [CAR], economy: DEFENCE_ROWS } as never);
  const send = post();
  const car = row('v', 'vehicles', 'Tin Groundcar', { seats: 4, cloaked: true });
  const on = (id: string, name: string, more: object = {}) => row(id, 'gear', name, { on_vehicle: 'v', ...more });
  await show([car, on('a', 'Tin Plates'), on('b', 'Hard Glass', { windows: { 2: 4 } }), on('c', 'Spare Seats'), on('d', 'Loud Lock'), on('e', 'Log Frame')], line(car, solo));
  for (const text of ['7 seats', 'tows up to 3 tons', 'SP 5 on the body, not on the glass', 'bulletproof glass, HP 9 per window (window 2: 5/9)', 'a DV14 Electronics/Security Tech Check']) expect(container.textContent).toContain(text);
  const boxes = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(boxes.map((b) => b.checked)).toEqual([false, true]);
  await act(async () => { boxes[0].click(); });
  expect(send).toHaveBeenLastCalledWith('/api/inventory/c/vehicles/v/switch', { what: 'ejector_seats', on: true });
  await act(async () => { container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click(); });
  expect(send).toHaveBeenLastCalledWith('/api/inventory/c/vehicles/v/switch', { what: 'cloak', on: false });
});

describe('the weapons of a vehicle (#594)', () => {
  beforeEach(() => setCatalogSnapshot({ vehicles: [CAR], weapons: GUN_WEAPONS, economy: [...GUN_ROWS] } as never));
  const choose = (label: string, value: string) => act(async () => {
    const s = container.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(s, value);
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const options = (label: string) => [...container.querySelectorAll(`[aria-label="${label}"] option`)].map((o) => o.textContent);

  it('asks where one points when its text leaves a choice', async () => {
    const send = post();
    const car = row('v', 'vehicles', 'Tin Groundcar');
    await show([car, row('t', 'gear', 'Hood Torch'), row('b', 'gear', 'Hood Burster')], line(car, solo));
    await choose('Upgrade to fit', 't');
    await click('Fit');
    expect(options('Where it points')).toEqual(['front', 'side', 'back']);
    await choose('Where it points', 'back');
    await click('Fit it');
    expect(send).toHaveBeenCalledWith('/api/inventory/c/vehicles/v/upgrade', { item_id: 't', facing: 'back' });
    await choose('Upgrade to fit', 'b');
    await click('Fit');
    expect(options('Where it points')).toEqual([]);
  });

  it('shows what is on it, mounts a two-handed ranged weapon and takes it off', async () => {
    const send = post();
    const car = row('v', 'vehicles', 'Tin Groundcar');
    const on = { on_vehicle: 'v' };
    const parts = [car, row('t', 'gear', 'Hood Torch', { ...on, facing: 'side' }), row('r', 'gear', 'Roof Ring', on)];
    await show([...parts, row('g', 'weapons', 'Tin Rifle'), row('p', 'weapons', 'Tin Pistol'), row('f', 'weapons', 'Great Fan'), row('d', 'weapons', 'Tin Rifle', { dropped: true })], line(car, solo));
    expect(container.textContent).toContain('Hood Torch: Tin Torch, points to the side.');
    expect(container.textContent).not.toContain('your Family');
    expect(options('Weapon for the Roof Ring')).toEqual(['Choose a weapon', 'Tin Rifle']);
    expect((button('Mount it') as HTMLButtonElement).disabled).toBe(true);
    await choose('Weapon for the Roof Ring', 'g');
    await click('Mount it');
    expect(send).toHaveBeenCalledWith('/api/inventory/c/vehicles/v/mount', { mount_id: 'r', weapon_id: 'g' });
    await show([...parts, row('g', 'weapons', 'Tin Rifle', { on_mount: 'r' })], line(car, solo));
    expect(container.textContent).toContain('Roof Ring: Tin Rifle, for a passenger');
    await click('Take it off');
    expect(send).toHaveBeenLastCalledWith('/api/inventory/c/vehicles/v/mount', { mount_id: 'r', weapon_id: null });
  });

  it('offers the Family’s gift to a Nomad until it was taken', async () => {
    const send = post();
    const car = row('v', 'vehicles', 'Tin Groundcar');
    const items = [car, row('r', 'gear', 'Roof Ring', { on_vehicle: 'v' })];
    await show(items, line(car, { ...nomad, family_gift: true } as CyberpunkCharacter));
    expect(button('Tin Coil')).toBeUndefined();
    await show(items, line(car, nomad));
    expect(button('Lost Gun')).toBeUndefined(); // the catalog does not know it
    send.mockRejectedValueOnce(new Error('No'));
    await click('Tin Coil');
    expect(button('Tin Coil')).toBeDefined();
    await click('Tin Coil');
    expect(send).toHaveBeenLastCalledWith('/api/inventory/c/vehicles/v/gift', { weapon: 'Tin Coil' });
    expect(button('Tin Coil')).toBeUndefined();
  });
});

it('#595: tanks and strips that are ready, and a reload with the spares', async () => {
  setCatalogSnapshot({ vehicles: [CAR], economy: DRIVING_ROWS } as never);
  const send = post();
  const car = row('v', 'vehicles', 'Tin Groundcar');
  const on = (id: string, name: string, data: object = {}) => row(id, 'gear', name, { on_vehicle: 'v', ...data });
  const fitted = [car, on('a', 'Whoosh Tank', { nos_hours: 7 }), on('b', 'Whoosh Tank'), on('c', 'Tack Rope', { strip_used: true }), on('d', 'Tack Rope'), on('e', 'Big Shovel'), on('f', 'Brain Cable')];
  await show(fitted, line(car, solo));
  expect(container.textContent).toContain('NOS: 1 of 2 tanks full; the next one in 7 h.');
  expect(container.textContent).toContain('Spike strips: 1 of 2 in place, 0 spare.');
  expect(container.textContent).toContain('its plow spares it and everybody in it');
  expect(button('Reload strips')!.disabled).toBe(true);
  await show([...fitted, { ...row('s', 'gear', 'Spare Spike Strip (Tack Rope)'), quantity: 3 }, row('g', 'gear', 'Spare Spike Strip (Tack Rope)', { dropped: true })], line(car, solo));
  expect(container.textContent).toContain('3 spare');
  await click('Reload strips');
  expect(send).toHaveBeenCalledWith('/api/inventory/c/vehicles/v/strips', {});
});
