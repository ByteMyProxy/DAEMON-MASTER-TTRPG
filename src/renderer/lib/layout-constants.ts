/**
 * Shared layout constants consumed by windowManagerStore, WindowFrame,
 * layout-persistence (validateBounds), and DesktopShell cold-start logic.
 *
 * DOCK_WIDTH is unconditionally 96px (w-24). The Dock container is always this width;
 * the showLabels toggle hides/shows label text within the fixed container.
 * Using a fixed width ensures all viewport-width calculations stay correct
 * regardless of the user's label preference.
 */
export const DOCK_WIDTH = 96 // px — must match Dock's w-24 class
