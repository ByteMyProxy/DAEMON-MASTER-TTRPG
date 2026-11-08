import { create } from 'zustand';
import { apiClient } from '@/lib/api';

export interface InventoryItem {
  id: string;
  character_id: string;
  item_key: string;
  item_name: string;
  item_category: string;
  item_data: string;
  quantity: number;
  purchase_price: number | null;
  acquired_at: string;
  equipped: 0 | 1;
  slot?: string | null;
}

export interface WishlistItem {
  id: string;
  character_id: string;
  item_key: string;
  item_name: string;
  item_data: string;
  added_at: string;
}

export interface Transaction {
  id: string;
  character_id: string;
  type: 'purchase' | 'sell' | 'adjustment' | 'seed';
  amount: number;
  balance_after: number;
  description: string;
  item_ids: string | null;
  created_at: string;
}

interface CheckoutLineItem {
  itemKey: string;
  quantity: number;
}

interface InventoryState {
  balance: number | null;
  items: InventoryItem[];
  wishlist: WishlistItem[];
  loading: boolean;
  error: string | null;
  fetchInventory: (characterId: string) => Promise<void>;
  checkout: (characterId: string, lineItems: CheckoutLineItem[]) => Promise<void>;
  sellItem: (characterId: string, inventoryId: string) => Promise<void>;
  /** Resolves to the server's warnings (e.g. 'two_handed_weapon'); [] when none. */
  setEquipped: (characterId: string, inventoryId: string, equipped: boolean, slot?: 'head' | 'body' | 'set' | 'shield') => Promise<string[]>;
  /** Server-validated cyberware install (#288); refetches the inventory afterwards. */
  installCyberware: (characterId: string, inventoryId: string, side?: 'left' | 'right') => Promise<void>;
  /** Uninstalls the item and its cascaded options (#288); refetches the inventory afterwards. */
  uninstallCyberware: (characterId: string, inventoryId: string) => Promise<void>;
  addToWishlist: (characterId: string, itemKey: string) => Promise<void>;
  removeFromWishlist: (characterId: string, wishlistId: string) => Promise<void>;
  refreshBalance: (characterId: string) => Promise<void>;
  transactions: Transaction[];
  fetchTransactions: (characterId: string) => Promise<void>;
  adjustBalance: (characterId: string, amount: number, description: string, source?: string) => Promise<void>;
}

export const useInventoryStore = create<InventoryState>((set, get) => ({
  balance: null,
  items: [],
  wishlist: [],
  transactions: [],
  loading: false,
  error: null,

  fetchInventory: async (characterId: string) => {
    set({ loading: true, error: null });
    try {
      const [balanceRes, itemsRes, wishlistRes] = await Promise.all([
        apiClient.get<{ balance: number }>(`/api/inventory/${encodeURIComponent(characterId)}/balance`),
        apiClient.get<{ items: InventoryItem[] }>(`/api/inventory/${encodeURIComponent(characterId)}/items`),
        apiClient.get<{ wishlist: WishlistItem[] }>(`/api/inventory/${encodeURIComponent(characterId)}/wishlist`),
      ]);
      set({
        balance: balanceRes.balance,
        items: itemsRes.items,
        wishlist: wishlistRes.wishlist,
        loading: false,
      });
    } catch (err) {
      console.error('[inventoryStore] fetchInventory:', err);
      set({ error: 'Failed to load inventory.', loading: false });
    }
  },

  refreshBalance: async (characterId: string) => {
    try {
      const res = await apiClient.get<{ balance: number }>(
        `/api/inventory/${encodeURIComponent(characterId)}/balance`
      );
      set({ balance: res.balance });
    } catch (err) {
      console.error('[inventoryStore] refreshBalance:', err);
    }
  },

  fetchTransactions: async (characterId: string) => {
    try {
      const res = await apiClient.get<{ transactions: Transaction[] }>(
        `/api/inventory/${encodeURIComponent(characterId)}/transactions`
      );
      set({ transactions: res.transactions });
    } catch (err) {
      console.error('[inventoryStore] fetchTransactions:', err);
    }
  },

  adjustBalance: async (characterId: string, amount: number, description: string, source?: string) => {
    try {
      const res = await apiClient.patch<{ balance: number }>(
        `/api/inventory/${encodeURIComponent(characterId)}/balance`,
        { amount, description, ...(source ? { source } : {}) }
      );
      set({ balance: res.balance });
    } catch (err) {
      console.error('[inventoryStore] adjustBalance:', err);
      throw err;
    }
  },

  checkout: async (characterId: string, lineItems: CheckoutLineItem[]) => {
    try {
      const res = await apiClient.post<{ items: InventoryItem[]; newBalance: number }>(
        `/api/inventory/${encodeURIComponent(characterId)}/checkout`,
        { items: lineItems, source: 'street' }
      );
      set((state) => ({
        balance: res.newBalance,
        items: [...state.items, ...res.items],
      }));
    } catch (err) {
      console.error('[inventoryStore] checkout:', err);
      throw err;
    }
  },

  sellItem: async (characterId: string, inventoryId: string) => {
    try {
      const res = await apiClient.post<{ sellPrice: number; newBalance: number }>(
        `/api/inventory/${encodeURIComponent(characterId)}/sell`,
        { inventoryId }
      );
      set((state) => ({
        balance: res.newBalance,
        items: state.items.filter((i) => i.id !== inventoryId),
      }));
    } catch (err) {
      console.error('[inventoryStore] sellItem:', err);
      throw err;
    }
  },

  setEquipped: async (characterId: string, inventoryId: string, equipped: boolean, slot?: 'head' | 'body' | 'set' | 'shield') => {
    try {
      const body: { equipped: boolean; slot?: 'head' | 'body' | 'set' | 'shield' } = { equipped };
      if (slot) body.slot = slot;
      const result = await apiClient.patch<{ equipped: InventoryItem; unequipped: InventoryItem[]; warnings?: string[] }>(
        `/api/inventory/${encodeURIComponent(characterId)}/items/${encodeURIComponent(inventoryId)}`,
        body
      );
      const { equipped: equippedItem, unequipped } = result;
      const unequippedIds = new Set(unequipped.map((i) => i.id));
      set((state) => ({
        items: state.items.map((i) => {
          if (i.id === equippedItem.id) return equippedItem;
          if (unequippedIds.has(i.id)) return unequipped.find((u) => u.id === i.id) ?? i;
          return i;
        }),
      }));
      return Array.isArray(result.warnings) ? result.warnings : [];
    } catch (err) {
      console.error('[inventoryStore] setEquipped:', err);
      throw err;
    }
  },

  installCyberware: async (characterId: string, inventoryId: string, side?: 'left' | 'right') => {
    try {
      await apiClient.post<{ installed: InventoryItem }>(
        `/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(inventoryId)}/install`,
        side ? { side } : {}
      );
    } catch (err) {
      console.error('[inventoryStore] installCyberware:', err);
      throw err;
    }
    await get().fetchInventory(characterId);
  },

  uninstallCyberware: async (characterId: string, inventoryId: string) => {
    try {
      await apiClient.post<{ uninstalled: InventoryItem[] }>(
        `/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(inventoryId)}/uninstall`,
        {}
      );
    } catch (err) {
      console.error('[inventoryStore] uninstallCyberware:', err);
      throw err;
    }
    await get().fetchInventory(characterId);
  },

  addToWishlist: async (characterId: string, itemKey: string) => {
    try {
      const item = await apiClient.post<WishlistItem>(
        `/api/inventory/${encodeURIComponent(characterId)}/wishlist`,
        { itemKey }
      );
      set((state) => ({
        wishlist: state.wishlist.some((w) => w.item_key === itemKey)
          ? state.wishlist
          : [...state.wishlist, item],
      }));
    } catch (err) {
      console.error('[inventoryStore] addToWishlist:', err);
      throw err;
    }
  },

  removeFromWishlist: async (characterId: string, wishlistId: string) => {
    try {
      await apiClient.delete(
        `/api/inventory/${encodeURIComponent(characterId)}/wishlist/${encodeURIComponent(wishlistId)}`
      );
      set((state) => ({
        wishlist: state.wishlist.filter((w) => w.id !== wishlistId),
      }));
    } catch (err) {
      console.error('[inventoryStore] removeFromWishlist:', err);
      throw err;
    }
  },
}));
