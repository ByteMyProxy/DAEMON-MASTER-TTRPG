// @vitest-environment jsdom
// #558: used and found cyberware asks for its surgeon first; what was bought does not. Invented [EXAMPLE] rows.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CyberwareTab } from './CyberwareTab';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_MEDICAL } from '@shared/data/__fixtures__/syntheticCatalog';
import { useInventoryStore } from '@/state/inventoryStore';
import { SURGERY_ERRORS } from '@shared/rules/surgery';
import type { CyberpunkCharacter } from '@shared/types/character';

vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: unknown }) =>
    createElement('select', { value, onChange: (e: { target: { value: string } }) => onValueChange(e.target.value) }, children as never),
  SelectTrigger: () => null, SelectValue: () => null,
  SelectContent: ({ children }: { children: unknown }) => children,
  SelectItem: ({ value, children }: { value: string; children: unknown }) => createElement('option', { value }, children as never),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cw = (name: string, install: string) => ({ name, type: 'fashionware', cost: 100, install, humanity_loss: '7 (2d6)', availability: 'premium', description: '[EXAMPLE] Invented.' });
const sheet = (role: string) => ({
  name: '[EXAMPLE] Vex', role, role_ability_rank: 4, humanity: 60, cyberware: [],
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
}) as unknown as CyberpunkCharacter;
const row = (name: string, data: object = {}) => ({
  id: 'a', character_id: 'c', item_key: `cyberware:${name.toLowerCase()}`, item_name: name, item_category: 'cyberware', item_data: JSON.stringify(data),
  quantity: 1, purchase_price: 100, acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null,
});
const CHECK = { total: 13, dv: 12 };
const humanity = { choice: 'roll', total: 9, humanity_before: 60, humanity_after: 51, emp_before: 6, emp_after: 5, max_after: 58, tier_after: 'none' };

describe('CyberwareTab: the surgeon', () => {
  let container: HTMLElement;
  let root: Root;
  const install = vi.fn();
  const hlRoll = vi.fn();
  const fetchInventory = async () => {}; // the same one: a new one is a new character to the tab
  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ cyberware: [cw('Skin Lamp', 'clinic'), cw('Glow Nails', 'mall')], 'medical-services': SYN_MEDICAL } as never);
    hlRoll.mockResolvedValue({ needs_choice: true, expr: '7 (2d6)', average: 7, dice: [4, 5], total: 9, expires_at: 'x' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => { root.unmount(); }); container.remove(); setCatalogSnapshot({}); });
  const show = async (item: ReturnType<typeof row>, role = 'Solo', balance = 5000, more: object = {}) => {
    useInventoryStore.setState({ items: [item], balance, fetchInventory, installCyberware: install, hlRoll } as never);
    await act(async () => { root.render(createElement(CyberwareTab, { character: { ...sheet(role), ...more }, characterId: 'c', campaignId: 'camp' })); });
  };
  const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;
  const click = (label: string) => act(async () => { button(label).click(); });
  const change = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  const input = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

  it('a bought piece goes straight to its Humanity roll, and the hours are said', async () => {
    await show(row('Skin Lamp'));
    expect(container.textContent).toContain('Installing takes 4 hours of surgery');
    await click('Install');
    expect(container.textContent).not.toContain('Surgeon:');
    install.mockResolvedValue({ installed: {}, humanity, surgery: null, hours: 4 });
    await click('Install (-9)');
    expect(install).toHaveBeenCalledWith('c', 'a', undefined, undefined, undefined);
    expect(container.textContent).toContain('4 hours passed.');
  });

  it('a found one: the hospital names its fee and refuses without the money', async () => {
    await show(row('Skin Lamp', { gm_granted: true }), 'Solo', 369);
    await click('Install');
    expect(hlRoll).not.toHaveBeenCalled();
    expect(container.textContent).toContain('370eb, it always works. 4 hours pass.');
    expect([button('Continue').disabled, container.textContent!.includes(SURGERY_ERRORS.FUNDS)]).toEqual([true, true]);
    await show(row('Skin Lamp', { gm_granted: true }));
    await click('Continue');
    install.mockResolvedValue({ installed: {}, humanity, surgery: { method: 'hospital', price: 370, balance: 0, check: null, success: true }, hours: 4 });
    await click('Install (-9)');
    expect(install).toHaveBeenCalledWith('c', 'a', undefined, undefined, { method: 'hospital' });
    expect(container.textContent).toContain('Paid 370eb. Humanity Loss 9');
  });

  it('a used one by a Medtech: both numbers, and a failure says that the piece is destroyed', async () => {
    await show(row('Skin Lamp', { hl_paid: true }));
    await click('Install');
    expect([...container.querySelectorAll('option')].map((o) => o.value)).not.toContain('self');
    const who = [...container.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'hospital'))!;
    await change(who, 'medtech');
    expect(container.textContent).toContain('over DV12, a failure destroys the cyberware');
    expect(button('Continue').disabled).toBe(true);
    await change(input("Surgeon's TECH"), '5');
    await change(input("Surgeon's Surgery level"), '4');
    await click('Continue');
    install.mockResolvedValue({ installed: null, humanity: null, surgery: { method: 'medtech', price: 0, balance: 5, check: { ...CHECK, total: 12 }, success: false }, hours: 2 });
    await click('Install (-9)');
    expect(install).toHaveBeenCalledWith('c', 'a', undefined, undefined, { method: 'medtech', tech: 5, skill_level: 4 });
    expect(container.textContent).toContain('rolled 12 against DV12. The surgery failed: Skin Lamp is destroyed and not installed. No Humanity Loss. 2 hours passed.');
  });

  it("a Medtech's own hands: only for Mall cyberware, up to twice the rank", async () => {
    for (const [name, level, error] of [['Skin Lamp', '6', SURGERY_ERRORS.SELF], ['Glow Nails', '9', SURGERY_ERRORS.LEVEL], ['Glow Nails', '8', null]] as const) {
      await show(row(name, { hl_paid: true }), 'Medtech');
      await click('Install');
      await change([...container.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'self'))!, 'self');
      await change(input("Surgeon's Surgery level"), level);
      expect(button('Continue').disabled).toBe(error !== null);
      if (error) expect(container.textContent).toContain(error);
      await click('Cancel');
      expect(button('Continue')).toBeUndefined();
    }
  });

  it('one who became something else still has those hands (#503)', async () => {
    const gains = Array.from({ length: 4 }, () => ({}));
    await show(row('Glow Nails', { hl_paid: true }), 'Solo', 5000, { role_ranks: [{ role: 'Medtech', gains }, { role: 'Solo', gains }] });
    await click('Install');
    expect([...container.querySelectorAll('option')].map((o) => o.value)).toContain('self');
  });
});
