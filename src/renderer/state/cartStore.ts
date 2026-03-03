import { create } from 'zustand';

export interface CartItem {
  itemKey: string;
  name: string;
  cost: number;
  category: string;
  quantity: number;
}

interface CartState {
  items: CartItem[];
  addItem: (item: Omit<CartItem, 'quantity'>) => void;
  removeItem: (itemKey: string) => void;
  updateQuantity: (itemKey: string, quantity: number) => void;
  clear: () => void;
  total: number;
}

export const useCartStore = create<CartState>((set, get) => ({
  items: [],
  total: 0,

  addItem: (item) => {
    set((state) => {
      const existing = state.items.find((i) => i.itemKey === item.itemKey);
      const items = existing
        ? state.items.map((i) =>
            i.itemKey === item.itemKey ? { ...i, quantity: i.quantity + 1 } : i
          )
        : [...state.items, { ...item, quantity: 1 }];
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
      const items = state.items.map((i) =>
        i.itemKey === itemKey ? { ...i, quantity } : i
      );
      return { items, total: items.reduce((sum, i) => sum + i.cost * i.quantity, 0) };
    });
  },

  clear: () => set({ items: [], total: 0 }),
}));
