import { create } from 'zustand';

/**
 * The character quick view right of the canvas (#55, #488). At 1280 px and wider it is a column (256 px, or a 48 px
 * strip when collapsed; remembered in localStorage). From 768 px it is always the strip and opens over the windows.
 * Below that it takes no room and opens as a drawer from the top bar.
 */
export const QUICK_VIEW_WIDTH = 256;
export const QUICK_VIEW_STRIP = 48;
const WIDE_MIN = 1280;
const STRIP_MIN = 768;
const COLLAPSED_KEY = 'dm-quick-view-collapsed';

export type QuickViewMode = 'wide' | 'strip' | 'drawer';

export interface QuickViewLayout {
  mode: QuickViewMode;
  expanded: boolean;
  /** Pixels taken from the canvas. */
  reserved: number;
}

export function quickViewLayout(viewportWidth: number, collapsed: boolean, open: boolean): QuickViewLayout {
  if (viewportWidth >= WIDE_MIN) {
    return { mode: 'wide', expanded: !collapsed, reserved: collapsed ? QUICK_VIEW_STRIP : QUICK_VIEW_WIDTH };
  }
  if (viewportWidth >= STRIP_MIN) return { mode: 'strip', expanded: open, reserved: QUICK_VIEW_STRIP };
  return { mode: 'drawer', expanded: open, reserved: 0 };
}

function readCollapsed(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
}

interface QuickViewStore {
  /** The wide column's state. */
  collapsed: boolean;
  /** The overlay's or drawer's state; never remembered. */
  open: boolean;
  /** Pixels the panel takes from the canvas now; 0 without an active campaign. Set by the panel, read by `canvasWidth`. */
  reserved: number;
  setCollapsed: (collapsed: boolean) => void;
  setOpen: (open: boolean) => void;
  setReserved: (reserved: number) => void;
}

export const useQuickViewStore = create<QuickViewStore>((set) => ({
  collapsed: readCollapsed(),
  open: false,
  reserved: 0,
  setCollapsed: (collapsed) => {
    try { localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* private browsing */ }
    set({ collapsed });
  },
  setOpen: (open) => set({ open }),
  setReserved: (reserved) => set({ reserved }),
}));
