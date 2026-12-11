// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 3): paired cyberware is bought as a two-copy pair.
import { useCartStore, quantityStep } from './cartStore';

const VIRTUALITY = { itemKey: 'cyberware:Virtuality', name: 'Virtuality', cost: 100, category: 'cyberware', paired: true };
const TELEOPTICS = { itemKey: 'cyberware:TeleOptics', name: 'TeleOptics', cost: 500, category: 'cyberware' };

const line = (key: string) => useCartStore.getState().items.find((i) => i.itemKey === key);

describe('cartStore paired cyberware (#288)', () => {
  beforeEach(() => {
    useCartStore.getState().clear();
  });

  it('adding a paired item adds a two-copy pair at the per-copy price', () => {
    useCartStore.getState().addItem(VIRTUALITY);
    const state = useCartStore.getState();
    expect(state.items[0].quantity).toBe(2);
    expect(state.total).toBe(200);
  });

  it('adding the paired item again adds another pair', () => {
    useCartStore.getState().addItem(VIRTUALITY);
    useCartStore.getState().addItem(VIRTUALITY);
    const state = useCartStore.getState();
    expect(state.items[0].quantity).toBe(4);
    expect(state.total).toBe(400);
  });

  it('CartPanel - on a paired line steps by 2: 4 -> 2, then 2 -> 0 removes the line', () => {
    useCartStore.getState().addItem(VIRTUALITY);
    useCartStore.getState().addItem(VIRTUALITY);
    const item = line(VIRTUALITY.itemKey)!;
    expect(quantityStep(item)).toBe(2);

    useCartStore.getState().updateQuantity(item.itemKey, 4 - quantityStep(item));
    expect(line(VIRTUALITY.itemKey)!.quantity).toBe(2);
    expect(useCartStore.getState().total).toBe(200);

    useCartStore.getState().updateQuantity(item.itemKey, 2 - 2);
    expect(useCartStore.getState().items.length).toBe(0);
    expect(useCartStore.getState().total).toBe(0);
  });

  it('updateQuantity on a paired item coerces odd counts up to even', () => {
    const key = VIRTUALITY.itemKey;
    useCartStore.getState().addItem(VIRTUALITY);

    useCartStore.getState().updateQuantity(key, 3);
    expect(line(key)!.quantity).toBe(4);
    useCartStore.getState().updateQuantity(key, 1);
    expect(line(key)!.quantity).toBe(2);
    useCartStore.getState().updateQuantity(key, 0);
    expect(line(key)).toBeUndefined();

    useCartStore.getState().addItem(VIRTUALITY);
    useCartStore.getState().updateQuantity(key, -1);
    expect(line(key)).toBeUndefined();
  });

  it('repeated adds of a paired item stop at 10 (checkout max)', () => {
    for (let n = 0; n < 8; n++) useCartStore.getState().addItem(VIRTUALITY);
    expect(line(VIRTUALITY.itemKey)!.quantity).toBe(10);
    expect(useCartStore.getState().total).toBe(1000);
  });

  it('updateQuantity on a paired item never passes 10: 11 -> 10, 9 -> 10', () => {
    const key = VIRTUALITY.itemKey;
    useCartStore.getState().addItem(VIRTUALITY);
    useCartStore.getState().updateQuantity(key, 11);
    expect(line(key)!.quantity).toBe(10);
    useCartStore.getState().updateQuantity(key, 2);
    useCartStore.getState().updateQuantity(key, 9);
    expect(line(key)!.quantity).toBe(10);
    expect(useCartStore.getState().total).toBe(1000);
  });

  it('non-paired items keep single-step quantities', () => {
    useCartStore.getState().addItem(TELEOPTICS);
    useCartStore.getState().addItem(TELEOPTICS);
    expect(line(TELEOPTICS.itemKey)!.quantity).toBe(2);
    useCartStore.getState().updateQuantity(TELEOPTICS.itemKey, 3);
    expect(line(TELEOPTICS.itemKey)!.quantity).toBe(3);
    expect(quantityStep(line(TELEOPTICS.itemKey)!)).toBe(1);
  });
});

// #474 Phase 3: ammunition lines are per (row, type); every line is capped at the checkout max (A4).
describe('cartStore ammunition lines and caps (#474)', () => {
  const ROW = 'ammunition:[example] flash canister';
  const BULLET = { itemKey: ROW, lineKey: `${ROW}|bullet`, name: '[EXAMPLE] Flash Canister', cost: 50, category: 'ammunition', ammoType: 'bullet', unitText: 'per 10 rounds' };
  const GRENADE = { itemKey: ROW, lineKey: `${ROW}|grenade`, name: '[EXAMPLE] Flash Canister', cost: 50, category: 'ammunition', ammoType: 'grenade', unitText: 'each' };
  const byLine = (k: string) => useCartStore.getState().items.find((i) => i.lineKey === k);

  beforeEach(() => {
    useCartStore.getState().clear();
  });

  it('two types of one row stay two lines', () => {
    useCartStore.getState().addItem(BULLET);
    useCartStore.getState().addItem(GRENADE);
    expect(useCartStore.getState().items).toHaveLength(2);
    expect(useCartStore.getState().total).toBe(100);
  });

  it('updateQuantity and removeItem address one line only', () => {
    useCartStore.getState().addItem(BULLET);
    useCartStore.getState().addItem(GRENADE);
    useCartStore.getState().updateQuantity(GRENADE.lineKey, 3);
    expect(byLine(BULLET.lineKey)!.quantity).toBe(1);
    expect(byLine(GRENADE.lineKey)!.quantity).toBe(3);
    expect(useCartStore.getState().total).toBe(200);
    useCartStore.getState().removeItem(BULLET.lineKey);
    expect(byLine(BULLET.lineKey)).toBeUndefined();
    expect(byLine(GRENADE.lineKey)!.quantity).toBe(3);
  });

  it('a line without lineKey defaults to its itemKey', () => {
    useCartStore.getState().addItem(TELEOPTICS);
    expect(useCartStore.getState().items[0].lineKey).toBe(TELEOPTICS.itemKey);
  });

  it('A4: 11 adds stay at 10, and updateQuantity(line, 50) gives 10', () => {
    for (let n = 0; n < 11; n++) useCartStore.getState().addItem(BULLET);
    expect(byLine(BULLET.lineKey)!.quantity).toBe(10);
    useCartStore.getState().updateQuantity(BULLET.lineKey, 3);
    useCartStore.getState().updateQuantity(BULLET.lineKey, 50);
    expect(byLine(BULLET.lineKey)!.quantity).toBe(10);
    expect(useCartStore.getState().total).toBe(500);
  });
});
