import type { TransactionType } from '@shared/types/ledger';
import type { Side } from '@shared/data/cyberwareMounts';
import { create } from 'zustand';
import type { BoughtQuality } from '@shared/data/weaponQuality';
import { apiClient } from '@/lib/api';
import type { TherapyOrder } from '@shared/rules/therapy';
import type { SculptOrder } from '@shared/rules/bodysculpt';
import type { SurgeryOrder } from '@shared/rules/surgery';
import type { HlRollResult, InstallResult, SculptResult, TherapyResult } from '@shared/types/humanity';

/** Where something is worn; an arm only for a glove (#609). */
export type EquipSlot = 'head' | 'body' | 'set' | 'shield' | 'left' | 'right';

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
  type: TransactionType;
  amount: number;
  balance_after: number;
  description: string;
  item_ids: string | null;
  created_at: string;
}

/** `POST .../cyberware/:inventoryId/destroy` answer (#293); `changed` is false when it was already destroyed. */
export interface CyberwareDestroyResult {
  item: InventoryItem;
  changed: boolean;
}

/** `POST .../cyberware/:inventoryId/medical-grade` answer (#293, Core p.893). */
export interface MedicalGradeResult {
  item: InventoryItem;
  uninstalled: InventoryItem[];
  cost: number;
  balance: number;
}

interface CheckoutLineItem {
  itemKey: string;
  quantity: number;
  /** #474: the ammunition type of an ammo line. */
  ammoType?: string;
  quality?: BoughtQuality;
  /** #587: the rooms of a craft. */
  rooms?: number;
}

interface InventoryState {
  /** Whose inventory this is: the character read last (#498). An answer for another character changes nothing here (#742). */
  characterId: string | null;
  /** Goes up with every change of any character's rows or money made here, for windows that hold their own copy. */
  changes: number;
  balance: number | null;
  items: InventoryItem[];
  wishlist: WishlistItem[];
  loading: boolean;
  error: string | null;
  fetchInventory: (characterId: string) => Promise<void>;
  /** On the street, through a Fixer (#619), or at the open Night Market (#620). */
  checkout: (characterId: string, lineItems: CheckoutLineItem[], where?: { npcId?: string; nightMarket?: boolean }) => Promise<void>;
  /** Resolves to the server's warnings (e.g. 'two_handed_weapon'); [] when none. */
  setEquipped: (characterId: string, inventoryId: string, equipped: boolean, slot?: EquipSlot) => Promise<string[]>;
  /** #609: a cyberware option goes into something worn (`on`) or comes out of it; refetches the inventory and balance afterwards. */
  hostOption: (characterId: string, hostId: string, itemId: string, on: boolean) => Promise<void>;
  /** Installs a program or hardware on a deck, or takes it off (#567): an hour each. */
  installProgram: (characterId: string, inventoryId: string, deckId: string) => Promise<void>;
  uninstallProgram: (characterId: string, inventoryId: string) => Promise<void>;
  /** Server-held Humanity Loss roll before install (#292); the server keeps it until install or expiry. */
  hlRoll: (characterId: string, inventoryId: string, side?: Side, host?: string) => Promise<HlRollResult>;
  /** Server-validated cyberware install (#288) with the Humanity Loss the server rolled (#292, #546); refetches the inventory afterwards. */
  installCyberware: (characterId: string, inventoryId: string, side?: Side, host?: string, order?: SurgeryOrder) => Promise<InstallResult>;
  /** #550: the Skill a Skill Chip was made for, chosen once; refetches the inventory afterwards. */
  nameSkillChip: (characterId: string, inventoryId: string, skill: string) => Promise<void>;
  /** #522: the Reload Action; `itemId` null empties the magazine. */
  /** `loaded` false: only begun (#602), or emptied. */
  /** `combatantId`: an NPC reloads a weapon of the vehicle they are in (#594). */
  reloadWeapon: (characterId: string, weaponId: string, itemId: string | null, combatantId?: string) => Promise<{ loaded?: boolean; reload?: { done: number; of: number } }>;
  /** #604: an attachment goes onto a weapon, or comes off it. Answers the hours that passed in the campaign (#605). */
  changeAttachment: (characterId: string, weaponId: string, change: 'attach' | 'detach', itemId: string) => Promise<number>;
  setWeaponKey: (characterId: string, weaponId: string, on: boolean) => Promise<void>;
  /** #600: a vial goes on a Light Melee Weapon, an Action in combat; `vialId` null: it has worn off. */
  coatWeapon: (characterId: string, weaponId: string, vialId: string | null) => Promise<void>;
  /** #552: puts an owned item into an implant, takes it out, or applies the vial in it. */
  changeHolder: (characterId: string, holderId: string, change: { hold: string } | { release: string } | { coat: boolean }) => Promise<void>;
  /** Humanity Loss therapy (#292); refetches the inventory and balance afterwards. */
  therapy: (characterId: string, order: TherapyOrder) => Promise<TherapyResult>;
  /** A new look (#557); refetches the inventory and balance afterwards. */
  bodysculpt: (characterId: string, order: SculptOrder) => Promise<SculptResult>;
  /** Uninstalls the item and its cascaded options (#288); refetches the inventory afterwards. */
  uninstallCyberware: (characterId: string, inventoryId: string) => Promise<void>;
  /** Marks one cyberware row destroyed (#293); refetches the inventory afterwards. */
  destroyCyberware: (characterId: string, inventoryId: string) => Promise<CyberwareDestroyResult>;
  /** #555: one piece is out of order after an EMP (`on`), or works again; refetches the inventory afterwards. */
  setShorted: (characterId: string, inventoryId: string, on: boolean) => Promise<void>;
  /** 50eb medical-grade replacement of a destroyed installed Cybereye/Cyberarm/Cyberleg (#293); refetches inventory and balance. */
  replaceWithMedicalGrade: (characterId: string, inventoryId: string) => Promise<MedicalGradeResult>;
  /** The new balance of a payment made elsewhere (rent, a home). */
  noteBalance: (characterId: string, balance: number) => void;
  addToWishlist: (characterId: string, itemKey: string) => Promise<void>;
  removeFromWishlist: (characterId: string, wishlistId: string) => Promise<void>;
  /** After something else changed this character's money: every window that shows it reads it again. */
  refreshBalance: (characterId: string) => Promise<void>;
  transactions: Transaction[];
  fetchTransactions: (characterId: string) => Promise<void>;
  adjustBalance: (characterId: string, amount: number, description: string, source?: string) => Promise<void>;
}

export const useInventoryStore = create<InventoryState>((set, get) => {
  const holdsOther = (characterId: string) => get().characterId !== null && get().characterId !== characterId;
  /** Applies the server's answer to a change for `characterId`, unless another character's inventory is held (#742). */
  const apply = (characterId: string, change: Partial<InventoryState> | ((s: InventoryState) => Partial<InventoryState>)) => {
    const other = holdsOther(characterId);
    set((s) => ({ ...(other ? {} : typeof change === 'function' ? change(s) : change), changes: s.changes + 1 }));
  };
  /** Reads the rows again after a change, unless another character's inventory was opened meanwhile. */
  const reread = async (characterId: string) => {
    if (holdsOther(characterId)) set((s) => ({ changes: s.changes + 1 }));
    else await get().fetchInventory(characterId);
  };

  return {
  characterId: null,
  changes: 0,
  balance: null,
  items: [],
  wishlist: [],
  transactions: [],
  loading: false,
  error: null,

  fetchInventory: async (characterId: string) => {
    const before = get().characterId;
    // What belongs to another character is never shown under this one's name, also when the read fails
    const other = before !== null && before !== characterId;
    set({ characterId, loading: true, error: null, ...(other ? { balance: null, items: [], wishlist: [], transactions: [] } : {}) });
    try {
      const [balanceRes, itemsRes, wishlistRes] = await Promise.all([
        apiClient.get<{ balance: number }>(`/api/inventory/${encodeURIComponent(characterId)}/balance`),
        apiClient.get<{ items: InventoryItem[] }>(`/api/inventory/${encodeURIComponent(characterId)}/items`),
        apiClient.get<{ wishlist: WishlistItem[] }>(`/api/inventory/${encodeURIComponent(characterId)}/wishlist`),
      ]);
      if (get().characterId !== characterId) return; // another character's inventory was opened meanwhile
      set({
        balance: balanceRes.balance,
        items: itemsRes.items,
        wishlist: wishlistRes.wishlist,
        loading: false,
      });
    } catch (err) {
      console.error('[inventoryStore] fetchInventory:', err);
      if (get().characterId !== characterId) return;
      set({ error: 'Failed to load inventory.', loading: false });
    }
  },

  refreshBalance: async (characterId: string) => {
    try {
      const res = await apiClient.get<{ balance: number }>(
        `/api/inventory/${encodeURIComponent(characterId)}/balance`
      );
      apply(characterId, { balance: res.balance });
    } catch (err) {
      console.error('[inventoryStore] refreshBalance:', err);
    }
  },

  fetchTransactions: async (characterId: string) => {
    try {
      const res = await apiClient.get<{ transactions: Transaction[] }>(
        `/api/inventory/${encodeURIComponent(characterId)}/transactions`
      );
      if (!holdsOther(characterId)) set({ transactions: res.transactions });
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
      apply(characterId, { balance: res.balance });
    } catch (err) {
      console.error('[inventoryStore] adjustBalance:', err);
      throw err;
    }
  },

  checkout: async (characterId: string, lineItems: CheckoutLineItem[], { npcId, nightMarket } = {}) => {
    try {
      const res = await apiClient.post<{ items: InventoryItem[]; newBalance: number }>(
        `/api/inventory/${encodeURIComponent(characterId)}/checkout`,
        { items: lineItems, source: nightMarket ? 'night_market' : 'street', ...(npcId ? { npc_id: npcId } : {}) }
      );
      apply(characterId, (state) => ({
        balance: res.newBalance,
        items: [...state.items, ...res.items],
      }));
    } catch (err) {
      console.error('[inventoryStore] checkout:', err);
      throw err;
    }
  },

  setEquipped: async (characterId: string, inventoryId: string, equipped: boolean, slot?: EquipSlot) => {
    try {
      const body: { equipped: boolean; slot?: EquipSlot } = { equipped };
      if (slot) body.slot = slot;
      const result = await apiClient.patch<{ equipped: InventoryItem; unequipped: InventoryItem[]; warnings?: string[] }>(
        `/api/inventory/${encodeURIComponent(characterId)}/items/${encodeURIComponent(inventoryId)}`,
        body
      );
      const { equipped: equippedItem, unequipped } = result;
      const unequippedIds = new Set(unequipped.map((i) => i.id));
      const split = get().items.some((i) => i.id === equippedItem.id && i.quantity !== equippedItem.quantity); // #609: one of a stack is worn
      apply(characterId, (state) => ({
        items: state.items.map((i) => {
          if (i.id === equippedItem.id) return equippedItem;
          if (unequippedIds.has(i.id)) return unequipped.find((u) => u.id === i.id) ?? i;
          return i;
        }),
      }));
      if (split) await refreshInventoryOf(characterId);
      return Array.isArray(result.warnings) ? result.warnings : [];
    } catch (err) {
      console.error('[inventoryStore] setEquipped:', err);
      throw err;
    }
  },

  installProgram: async (characterId, inventoryId, deckId) => {
    const { items } = await apiClient.post<{ items: InventoryItem[] }>(
      `/api/inventory/${encodeURIComponent(characterId)}/programs/${encodeURIComponent(inventoryId)}/install`, { deckId },
    );
    apply(characterId, { items });
  },

  uninstallProgram: async (characterId, inventoryId) => {
    const { items } = await apiClient.post<{ items: InventoryItem[] }>(
      `/api/inventory/${encodeURIComponent(characterId)}/programs/${encodeURIComponent(inventoryId)}/uninstall`, {},
    );
    apply(characterId, { items });
  },

  hlRoll: async (characterId: string, inventoryId: string, side?: Side, host?: string) => {
    try {
      const body: { side?: Side; host?: string } = {};
      if (side) body.side = side;
      if (host !== undefined) body.host = host;
      return await apiClient.post<HlRollResult>(
        `/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(inventoryId)}/hl-roll`,
        body
      );
    } catch (err) {
      console.error('[inventoryStore] hlRoll:', err);
      throw err;
    }
  },

  installCyberware: async (characterId: string, inventoryId: string, side?: Side, host?: string, order?: SurgeryOrder) => {
    let res: InstallResult;
    try {
      const body: { side?: Side; host?: string } & Partial<SurgeryOrder> = { ...order };
      if (side) body.side = side;
      if (host !== undefined) body.host = host;
      res = await apiClient.post<InstallResult>(
        `/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(inventoryId)}/install`,
        body
      );
    } catch (err) {
      console.error('[inventoryStore] installCyberware:', err);
      throw err;
    }
    await reread(characterId);
    return res;
  },

  nameSkillChip: async (characterId: string, inventoryId: string, skill: string) => {
    try {
      await apiClient.post<{ item: InventoryItem }>(
        `/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(inventoryId)}/chip-skill`,
        { skill }
      );
    } catch (err) {
      console.error('[inventoryStore] nameSkillChip:', err);
      throw err;
    }
    await reread(characterId);
  },

  reloadWeapon: async (characterId, weaponId, itemId, combatantId) => {
    try {
      return await apiClient.post<{ loaded?: boolean; reload?: { done: number; of: number } }>(`/api/inventory/${encodeURIComponent(characterId)}/weapons/${encodeURIComponent(weaponId)}/reload`, { item_id: itemId, ...(combatantId === undefined ? {} : { combatant_id: combatantId }) });
    } catch (err) {
      console.error('[inventoryStore] reloadWeapon:', err);
      throw err;
    } finally {
      await refreshInventoryOf(characterId);
    }
  },

  changeAttachment: async (characterId, weaponId, change, itemId) => {
    try {
      const done = await apiClient.post<{ hours?: number } | undefined>(`/api/inventory/${encodeURIComponent(characterId)}/weapons/${encodeURIComponent(weaponId)}/${change}`, { item_id: itemId });
      return done?.hours ?? 0;
    } catch (err) {
      console.error('[inventoryStore] changeAttachment:', err);
      throw err;
    } finally {
      await refreshInventoryOf(characterId);
    }
  },

  hostOption: async (characterId, hostId, itemId, on) => {
    try {
      await apiClient.post(`/api/inventory/${encodeURIComponent(characterId)}/worn/${encodeURIComponent(hostId)}/option`, { item_id: itemId, on });
    } catch (err) {
      console.error('[inventoryStore] hostOption:', err);
      throw err;
    } finally {
      await refreshInventoryOf(characterId);
    }
  },

  setWeaponKey: async (characterId, weaponId, on) => {
    try {
      await apiClient.post(`/api/inventory/${encodeURIComponent(characterId)}/weapons/${encodeURIComponent(weaponId)}/key`, { on });
    } catch (err) {
      console.error('[inventoryStore] setWeaponKey:', err);
      throw err;
    } finally {
      await refreshInventoryOf(characterId);
    }
  },

  coatWeapon: async (characterId, weaponId, vialId) => {
    try {
      await apiClient.post(`/api/inventory/${encodeURIComponent(characterId)}/weapons/${encodeURIComponent(weaponId)}/coat`, { item_id: vialId });
    } catch (err) {
      console.error('[inventoryStore] coatWeapon:', err);
      throw err;
    } finally {
      await refreshInventoryOf(characterId);
    }
  },

  changeHolder: async (characterId, holderId, change) => {
    const path = `/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(holderId)}`;
    try {
      if ('coat' in change) await apiClient.post(`${path}/coat`, { on: change.coat });
      else if ('hold' in change) await apiClient.post(`${path}/hold`, { item_id: change.hold });
      else await apiClient.post(`${path}/release`, { item_id: change.release });
    } catch (err) {
      console.error('[inventoryStore] changeHolder:', err);
      throw err;
    }
    await reread(characterId);
  },

  therapy: async (characterId: string, order: TherapyOrder) => {
    let res: TherapyResult;
    try {
      res = await apiClient.post<TherapyResult>(
        `/api/inventory/${encodeURIComponent(characterId)}/humanity/therapy`,
        order
      );
    } catch (err) {
      console.error('[inventoryStore] therapy:', err);
      throw err;
    }
    apply(characterId, { balance: res.balance });
    await reread(characterId);
    return res;
  },

  bodysculpt: async (characterId: string, order: SculptOrder) => {
    const res = await apiClient.post<SculptResult>(`/api/inventory/${encodeURIComponent(characterId)}/bodysculpt`, order);
    apply(characterId, { balance: res.balance });
    await reread(characterId);
    return res;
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
    await reread(characterId);
  },

  destroyCyberware: async (characterId: string, inventoryId: string) => {
    let res: CyberwareDestroyResult;
    try {
      res = await apiClient.post<CyberwareDestroyResult>(
        `/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(inventoryId)}/destroy`,
        {}
      );
    } catch (err) {
      console.error('[inventoryStore] destroyCyberware:', err);
      throw err;
    }
    await reread(characterId);
    return res;
  },

  setShorted: async (characterId: string, inventoryId: string, on: boolean) => {
    try {
      await apiClient.post(`/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(inventoryId)}/shorted`, { on });
    } catch (err) {
      console.error('[inventoryStore] setShorted:', err);
      throw err;
    }
    await reread(characterId);
  },

  replaceWithMedicalGrade: async (characterId: string, inventoryId: string) => {
    let res: MedicalGradeResult;
    try {
      res = await apiClient.post<MedicalGradeResult>(
        `/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(inventoryId)}/medical-grade`,
        {}
      );
    } catch (err) {
      console.error('[inventoryStore] replaceWithMedicalGrade:', err);
      throw err;
    }
    apply(characterId, { balance: res.balance });
    await reread(characterId);
    return res;
  },

  noteBalance: (characterId: string, balance: number) => apply(characterId, { balance }),

  addToWishlist: async (characterId: string, itemKey: string) => {
    try {
      const item = await apiClient.post<WishlistItem>(
        `/api/inventory/${encodeURIComponent(characterId)}/wishlist`,
        { itemKey }
      );
      apply(characterId, (state) => ({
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
      apply(characterId, (state) => ({
        wishlist: state.wishlist.filter((w) => w.id !== wishlistId),
      }));
    } catch (err) {
      console.error('[inventoryStore] removeFromWishlist:', err);
      throw err;
    }
  },
  };
});

/** After something outside a sheet changed this character's rows (time passed, a repair, an item gift): reads them again only when this store holds them. Never rejects. */
export async function refreshInventoryOf(characterId: string | null | undefined): Promise<void> {
  const store = useInventoryStore.getState();
  if (characterId && store.characterId === characterId) await store.fetchInventory(characterId);
}
