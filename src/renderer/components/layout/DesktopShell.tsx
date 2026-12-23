import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/state/appStore'
import { useCampaignStore } from '@/state/campaignStore'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import type { PersistedWindow, PersistedTabGroup, LayoutSnapshot } from '@/state/windowManagerStore'
import { saveLayout, loadLayout, validateBounds } from '@/lib/layout-persistence'
import { canvasHeight, canvasWidth } from '@/lib/canvas'
import { registerComponents } from './componentRegistry'
import { DesktopCanvas } from './DesktopCanvas'
import { DesktopTopBar } from './DesktopTopBar'
import { Dock } from './Dock'
import { CharacterQuickView } from './CharacterQuickView'
import { CommandPalette } from '@/components/CommandPalette'

export function DesktopShell() {
  const checkHealth = useAppStore((s) => s.checkHealth)
  const fetchActiveCampaign = useCampaignStore((s) => s.fetchActiveCampaign)
  const { openWindow } = useWindowManagerStore()
  const [paletteOpen, setPaletteOpen] = useState(false)

  // Global keyboard shortcuts:
  //   Cmd/Ctrl+K — open command palette
  //   Shift+?    — open keyboard shortcuts window
  //
  // B1: Guard Shift+? against input/textarea focus — prevents '?' typed in
  // the chat input from opening the shortcuts window. Cmd/Ctrl+K does not
  // need this guard (modifier key is unlikely during normal text entry).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      const isEditable =
        tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable

      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
        return
      }
      if (e.shiftKey && e.key === '?' && !isEditable) {
        e.preventDefault()
        openWindow('keyboardShortcuts')
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [openWindow])
  // Register window components once on mount (populates COMPONENT_REGISTRY + COMPONENT_DEFAULTS)
  // IMPORTANT: this effect must be declared before the restore effect — registerComponents()
  // must run before restoreLayout() so COMPONENT_DEFAULTS is populated.
  useEffect(() => {
    registerComponents()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Migrated from Shell.tsx — boot-time API health check
  useEffect(() => { checkHealth() }, [checkHealth])

  // Migrated from Shell.tsx — ensure active campaign is loaded on any page
  // (ChatPanel session restore depends on activeCampaign being populated)
  useEffect(() => { void fetchActiveCampaign() }, [fetchActiveCampaign])

  const activeCampaign = useCampaignStore((s) => s.activeCampaign)
  const { restoreLayout, closeWindow } = useWindowManagerStore()
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Save: debounced subscribe — fires 300ms after last window state change.
  // Keyed to activeCampaign?.id (not the full object) to avoid re-subscribing
  // on unrelated campaign object mutations.
  useEffect(() => {
    if (!activeCampaign) return
    const campaignId = activeCampaign.id
    const unsub = useWindowManagerStore.subscribe((state) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        // Don't overwrite the campaign layout with an empty canvas — applying a
        // Clean profile (or any zero-window state) is a temporary workspace action,
        // not a campaign layout change. Skipping prevents the cold-start chat
        // fallback from firing on the next restore.
        if (state.windows.length === 0) return
        const persisted: PersistedWindow[] = state.windows.map((w) => ({
          componentKey: w.componentKey,
          x: w.x, y: w.y, width: w.width, height: w.height,
          minimized: w.minimized, maximized: w.maximized,
          snappedTo: w.snappedTo, restoreState: w.restoreState,
          history: w.history,
          historyIndex: w.historyIndex,
        }))
        const persistedGroups: PersistedTabGroup[] = state.tabGroups
          .map((g) => ({
            windowIndices: g.windowIds
              .map((wid) => state.windows.findIndex((w) => w.id === wid))
              .filter((idx) => idx !== -1),
            activeIndex: Math.max(0, g.windowIds.indexOf(g.activeId)),
          }))
          .filter((pg) => pg.windowIndices.length > 0)
        saveLayout(campaignId, { windows: persisted, tabGroups: persistedGroups })
      }, 300)
    })
    return () => {
      // Flush pending save synchronously before unsubscribing — prevents data
      // loss when switching campaigns within the 300ms debounce window.
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const currentState = useWindowManagerStore.getState()
      if (currentState.windows.length > 0) {
        const persisted: PersistedWindow[] = currentState.windows.map((w) => ({
          componentKey: w.componentKey,
          x: w.x, y: w.y, width: w.width, height: w.height,
          minimized: w.minimized, maximized: w.maximized,
          snappedTo: w.snappedTo, restoreState: w.restoreState,
          history: w.history,
          historyIndex: w.historyIndex,
        }))
        const persistedGroups: PersistedTabGroup[] = currentState.tabGroups
          .map((g) => ({
            windowIndices: g.windowIds
              .map((wid) => currentState.windows.findIndex((w) => w.id === wid))
              .filter((idx) => idx !== -1),
            activeIndex: Math.max(0, g.windowIds.indexOf(g.activeId)),
          }))
          .filter((pg) => pg.windowIndices.length > 0)
        saveLayout(campaignId, { windows: persisted, tabGroups: persistedGroups })
      }
      unsub()
    }
  }, [activeCampaign?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Restore: reactive on campaign change — closes current windows and restores
  // the saved layout for the incoming campaign (or opens cold desktop chat).
  useEffect(() => {
    const windows = useWindowManagerStore.getState().windows
    // Close any windows from the previous campaign
    windows.forEach((w) => closeWindow(w.id))

    if (!activeCampaign) return

    const saved = loadLayout(activeCampaign.id)
    if (saved && saved.windows.length > 0) {
      const validated: LayoutSnapshot = {
        windows: saved.windows.map(validateBounds),
        tabGroups: saved.tabGroups,
      }
      restoreLayout(validated)
      // Maximized and snapped windows were saved for the canvas width of that moment
      useWindowManagerStore.getState().refitCanvas()
    } else {
      // Cold desktop: open chat centered, full canvas height, 1/3 canvas width
      const chatWidth = Math.floor(canvasWidth() / 3)
      const x = Math.floor((canvasWidth() - chatWidth) / 2)
      useWindowManagerStore.getState().openWindow('chat')
      const opened = useWindowManagerStore.getState().windows.find((w) => w.componentKey === 'chat')
      if (opened) {
        useWindowManagerStore.getState().moveWindow(opened.id, x, 0)
        useWindowManagerStore.getState().resizeWindow(opened.id, chatWidth, canvasHeight())
      }
    }
  }, [activeCampaign?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex flex-col h-screen bg-void overflow-hidden">
      <DesktopTopBar onOpenPalette={() => setPaletteOpen(true)} />
      {/* Dock (left sidebar) + Canvas (flex-1, canvas-relative window positioning) */}
      <div className="flex flex-1 overflow-hidden">
        <Dock onOpenPalette={() => setPaletteOpen(true)} />
        <DesktopCanvas />
        <CharacterQuickView />
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  )
}
