import { useEffect, useRef } from 'react'
import { useAppStore } from '@/state/appStore'
import { useCampaignStore } from '@/state/campaignStore'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import type { PersistedWindow } from '@/state/windowManagerStore'
import { saveLayout, loadLayout, validateBounds } from '@/lib/layout-persistence'
import { registerComponents } from './componentRegistry'
import { DesktopCanvas } from './DesktopCanvas'
import { DesktopTopBar } from './DesktopTopBar'
import { DraggableDesktopIcon } from './DraggableDesktopIcon'
import { DESKTOP_ICONS } from './desktopIcons'

export function DesktopShell() {
  const checkHealth = useAppStore((s) => s.checkHealth)
  const fetchActiveCampaign = useCampaignStore((s) => s.fetchActiveCampaign)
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
        const persisted: PersistedWindow[] = state.windows.map((w) => ({
          componentKey: w.componentKey,
          x: w.x, y: w.y, width: w.width, height: w.height,
          minimized: w.minimized, maximized: w.maximized,
          snappedTo: w.snappedTo, restoreState: w.restoreState,
        }))
        saveLayout(campaignId, persisted)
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
      const persisted: PersistedWindow[] = currentState.windows.map((w) => ({
        componentKey: w.componentKey,
        x: w.x, y: w.y, width: w.width, height: w.height,
        minimized: w.minimized, maximized: w.maximized,
        snappedTo: w.snappedTo, restoreState: w.restoreState,
      }))
      saveLayout(campaignId, persisted)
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
    if (saved && saved.length > 0) {
      const validated = saved.map(validateBounds)
      restoreLayout(validated)
    } else {
      // Cold desktop: open chat on the right side (80px from right edge)
      const chatWidth = 480
      const x = window.innerWidth - chatWidth - 80
      useWindowManagerStore.getState().openWindow('chat')
      const opened = useWindowManagerStore.getState().windows.find((w) => w.componentKey === 'chat')
      if (opened) useWindowManagerStore.getState().moveWindow(opened.id, x, 80)
    }
  }, [activeCampaign?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex flex-col h-screen bg-void overflow-hidden">
      <DesktopTopBar />
      <div className="relative flex-1 overflow-hidden">
        <DesktopCanvas />
        {/* Desktop icons — top-left corner of canvas */}
        <div className="absolute top-4 left-4 flex flex-col gap-3 pointer-events-none">
          {DESKTOP_ICONS.map((icon) => (
            <DraggableDesktopIcon key={icon.componentKey} {...icon} />
          ))}
        </div>
      </div>
    </div>
  )
}
