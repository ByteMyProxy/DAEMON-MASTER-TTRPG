import { create } from 'zustand';
import type { BoughtQuality } from '@shared/data/weaponQuality';
import { CHECKOUT_MAX_QUANTITY } from '@shared/schemas/checkoutLimits';

export interface CartItem {
  itemKey: string;
  /** The cart line identity: `itemKey|ammoType` for ammunition (#474), `itemKey|quality` for a Poor or Excellent weapon (#607), else `itemKey`. */
  lineKey: string;
  /** #474: the ammunition type of an ammo line (sent to checkout). */
  ammoType?: string;
  /** #607: the quality of a weapon line (sent to checkout); absent = standard. */
  quality?: BoughtQuality;
  /** #474: fixed unit text of an ammo line ('per 10 rounds' or 'each'). */
  unitText?: string;
  name: string;
  cost: number;
  category: string;
  /** The catalog's price category (#619). */
  availability?: string;
  quantity: number;
  /** Paired cyberware (one per eye/leg) is bought as a two-copy pair; cost stays per copy. */
  paired?: boolean;
}

interface CartState {
  items: CartItem[];
  /** `lineKey` defaults to `itemKey`. */
  addItem: (item: Omit<CartItem, 'quantity' | 'lineKey'> & { lineKey?: string }) => void;
  removeItem: (lineKey: string) => void;
  updateQuantity: (lineKey: string, quantity: number) => void;
  clear: () => void;
  total: number;
}

/** Quantity change per +/- click: a paired item moves by a whole pair. */
export function quantityStep(item: Pick<CartItem, 'paired'>): 1 | 2 {
  return item.paired ? 2 : 1;
}

/** Largest whole-pair quantity checkout accepts (the even number at or below its max). */
const PAIRED_MAX_QUANTITY = CHECKOUT_MAX_QUANTITY - (CHECKOUT_MAX_QUANTITY % 2);

export const useCartStore = create<CartState>((set, get) => ({
  items: [],
  total: 0,

  addItem: (item) => {
    set((state) => {
      const step = quantityStep(item);
      const lineKey = item.lineKey ?? item.itemKey;
      const existing = state.items.find((i) => i.lineKey === lineKey);
      // #474 A4: every line is capped at the checkout max (paired lines at the largest whole pair).
      const items = existing
        ? state.items.map((i) =>
            i.lineKey === lineKey
              ? { ...i, quantity: Math.min(i.quantity + step, i.paired ? PAIRED_MAX_QUANTITY : CHECKOUT_MAX_QUANTITY) }
              : i
          )
        : [...state.items, { ...item, lineKey, quantity: step }];
      return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
    });
  },

  removeItem: (lineKey) => {
    set((state) => {
      const items = state.items.filter((i) => i.lineKey !== lineKey);
      return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
    });
  },

  updateQuantity: (lineKey, quantity) => {
    set((state) => {
      if (quantity <= 0) {
        const items = state.items.filter((i) => i.lineKey !== lineKey);
        return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
      }
      const items = state.items.map((i) => {
        if (i.lineKey !== lineKey) return i;
        // Paired items stay whole pairs: an odd count rounds up to the next even one, capped at the checkout max.
        // #474 A4: a non-paired line is capped at the checkout max too.
        const q = i.paired
          ? Math.min(quantity % 2 !== 0 ? quantity + 1 : quantity, PAIRED_MAX_QUANTITY)
          : Math.min(quantity, CHECKOUT_MAX_QUANTITY);
        return { ...i, quantity: q };
      });
      return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
    });
  },

  clear: () => set({ items: [], total: 0 }),
}));
