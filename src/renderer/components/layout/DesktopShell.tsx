import { useEffect } from 'react'
import { useAppStore } from '@/state/appStore'
import { useCampaignStore } from '@/state/campaignStore'
import { registerComponents } from './componentRegistry'
import { DesktopCanvas } from './DesktopCanvas'
import { DesktopTopBar } from './DesktopTopBar'
import { DraggableDesktopIcon } from './DraggableDesktopIcon'
import { DESKTOP_ICONS } from './desktopIcons'

export function DesktopShell() {
  const checkHealth = useAppStore((s) => s.checkHealth)
  const fetchActiveCampaign = useCampaignStore((s) => s.fetchActiveCampaign)
  // Register window components once on mount (populates COMPONENT_REGISTRY + COMPONENT_DEFAULTS)
  useEffect(() => {
    registerComponents()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Migrated from Shell.tsx — boot-time API health check
  useEffect(() => { checkHealth() }, [checkHealth])

  // Migrated from Shell.tsx — ensure active campaign is loaded on any page
  // (ChatPanel session restore depends on activeCampaign being populated)
  useEffect(() => { void fetchActiveCampaign() }, [fetchActiveCampaign])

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
