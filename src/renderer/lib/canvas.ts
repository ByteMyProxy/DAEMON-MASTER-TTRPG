import { useQuickViewStore } from '@/state/quickViewStore';
import { DOCK_WIDTH } from './layout-constants';

/** Width of the window canvas: the viewport without the dock and the character quick view (#488). */
export function canvasWidth(): number {
  return window.innerWidth - DOCK_WIDTH - useQuickViewStore.getState().reserved;
}

/** Height of the window canvas: the viewport without the 40 px top bar. */
export function canvasHeight(): number {
  return window.innerHeight - 40;
}
