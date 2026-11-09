import { create } from 'zustand';
import { CHECKOUT_MAX_QUANTITY } from '@shared/schemas/checkoutLimits';

export interface CartItem {
  itemKey: string;
  name: string;
  cost: number;
  category: string;
  quantity: number;
  /** Paired cyberware (one per eye/leg) is bought as a two-copy pair; cost stays per copy. */
  paired?: boolean;
}

interface CartState {
  items: CartItem[];
  addItem: (item: Omit<CartItem, 'quantity'>) => void;
  removeItem: (itemKey: string) => void;
  updateQuantity: (itemKey: string, quantity: number) => void;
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
      const existing = state.items.find((i) => i.itemKey === item.itemKey);
      const items = existing
        ? state.items.map((i) =>
            i.itemKey === item.itemKey
              ? { ...i, quantity: i.paired ? Math.min(i.quantity + step, PAIRED_MAX_QUANTITY) : i.quantity + step }
              : i
          )
        : [...state.items, { ...item, quantity: step }];
      return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
    });
  },

  removeItem: (itemKey) => {
    set((state) => {
      const items = state.items.filter((i) => i.itemKey !== itemKey);
      return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
    });
  },

  updateQuantity: (itemKey, quantity) => {
    set((state) => {
      if (quantity <= 0) {
        const items = state.items.filter((i) => i.itemKey !== itemKey);
        return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
      }
      const items = state.items.map((i) => {
        if (i.itemKey !== itemKey) return i;
        // Paired items stay whole pairs: an odd count rounds up to the next even one, capped at the checkout max.
        const q = i.paired ? Math.min(quantity % 2 !== 0 ? quantity + 1 : quantity, PAIRED_MAX_QUANTITY) : quantity;
        return { ...i, quantity: q };
      });
      return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
    });
  },

  clear: () => set({ items: [], total: 0 }),
}));
