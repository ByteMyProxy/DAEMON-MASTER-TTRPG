import { useState, useRef, useEffect } from 'react'
import { ChevronDown, ChevronRight, Search, User } from 'lucide-react'
import { useCampaignStore } from '@/state/campaignStore'
import { useSessionStore } from '@/state/sessionStore'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { ActiveWindowsPanel } from './ActiveWindowsPanel'
import { ProfileMenu } from './ProfileMenu'
import { useQuickViewStore } from '@/state/quickViewStore'

// ---------------------------------------------------------------------------
// Dropdown helpers
// ---------------------------------------------------------------------------

type DropdownItem =
  | { label: string; onClick?: () => void; separator?: false; submenu?: DropdownItem[] }
  | { separator: true; label?: never; onClick?: never; submenu?: never }

function Dropdown({ label, items }: { label: string; items: DropdownItem[] }) {
  const [open, setOpen] = useState(false)
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-0.5 px-2 py-1 text-xs uppercase tracking-widest font-mono text-text-muted hover:text-text hover:bg-surface-raised transition-colors select-none"
      >
        {label}
        <ChevronDown className="w-3 h-3" />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1 z-50 min-w-44 rounded-none border border-border border-l-2 border-l-amber/50 bg-surface shadow-2xl overflow-hidden">
          {items.map((item, i) =>
            item.separator ? (
              <div key={i} className="border-t border-border my-1" />
            ) : item.submenu ? (
              <div key={i}>
                <button
                  onClick={() => setOpenSubmenu(openSubmenu === item.label ? null : item.label!)}
                  className="w-full text-left flex items-center justify-between px-3 py-1.5 text-xs text-text-muted hover:text-text hover:bg-surface-raised transition-colors"
                >
                  {item.label}
                  <ChevronRight className={`w-3 h-3 transition-transform duration-150 ${openSubmenu === item.label ? 'rotate-90' : ''}`} />
                </button>
                {openSubmenu === item.label && (
                  <div className="border-l border-border/60 ml-3">
                    {item.submenu.map((sub, j) =>
                      sub.separator ? (
                        <div key={j} className="border-t border-border my-1" />
                      ) : (
                        <button
                          key={j}
                          onClick={() => { sub.onClick?.(); setOpen(false); setOpenSubmenu(null) }}
                          className="w-full text-left px-3 py-1.5 text-xs text-text-muted hover:text-text hover:bg-surface-raised transition-colors"
                        >
                          {sub.label}
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            ) : (
              <button
                key={i}
                onClick={() => { item.onClick?.(); setOpen(false) }}
                className="w-full text-left px-3 py-1.5 text-xs text-text-muted hover:text-text hover:bg-surface-raised transition-colors"
              >
                {item.label}
              </button>
            )
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// DesktopTopBar
// ---------------------------------------------------------------------------

export function DesktopTopBar({ onOpenPalette }: { onOpenPalette?: () => void }) {
  const [panelOpen, setPanelOpen] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  // localStorage-gated first-run callout — try/catch required (throws in private browsing)
  const [showSearchCallout, setShowSearchCallout] = useState(() => {
    try { return !localStorage.getItem('palette-hint-seen') } catch { return false }
  })

  function dismissSearchCallout() {
    setShowSearchCallout(false)
    try { localStorage.setItem('palette-hint-seen', '1') } catch { /* ignore — private browsing */ }
  }
  const activeCampaign = useCampaignStore((s) => s.activeCampaign)
  const currentSession = useSessionStore((s) => s.currentSession)
  const { windows, openWindow } = useWindowManagerStore()
  const quickViewOpen = useQuickViewStore((s) => s.open)
  const setQuickViewOpen = useQuickViewStore((s) => s.setOpen)

  // Close active-windows panel on click outside
  useEffect(() => {
    if (!panelOpen) return
    function onClickOutside(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setPanelOpen(false)
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [panelOpen])

  const logoItems: DropdownItem[] = [
    { label: 'About DAEMON//MASTER', onClick: () => {} },
    { separator: true },
    { label: 'Quit', onClick: () => window.close() },
  ]

  const settingsItems: DropdownItem[] = [
    { label: 'General', onClick: () => openWindow('settings') },
    {
      label: 'Sourcebooks',
      submenu: [
        { label: 'Manage', onClick: () => openWindow('sourcebooks') },
        { label: 'Cache', onClick: () => openWindow('sourcebookCache') },
        { label: 'Category Health', onClick: () => openWindow('sourcebookCatalog') },
        { label: 'Audit', onClick: () => openWindow('sourcebookAudit') },
        { label: 'Maps', onClick: () => openWindow('maps') },
      ],
    },
    { separator: true },
    { label: 'Keyboard Shortcuts', onClick: () => openWindow('keyboardShortcuts') },
  ]

  const contextLabel = activeCampaign
    ? currentSession
      ? `${activeCampaign.name} — ${currentSession.name ?? 'Active Session'}`
      : activeCampaign.name
    : 'No Campaign'

  return (
    <div className="relative h-10 bg-surface border-b border-amber/25 flex items-center justify-between px-2 shrink-0 z-[200]">
      {/* Left: Logo + Settings dropdowns */}
      <div className="flex items-center gap-1">
        <Dropdown label="DAEMON//MASTER" items={logoItems} />
        <ProfileMenu />
        <Dropdown label="Settings" items={settingsItems} />
      </div>

      {/* Center: Campaign / session context */}
      <span className="absolute left-1/2 -translate-x-1/2 text-xs tracking-widest uppercase text-text-muted max-w-xs flex items-center gap-1.5 pointer-events-none">
        <span className={`w-1.5 h-1.5 shrink-0 inline-block ${activeCampaign && currentSession ? 'bg-neon-green' : 'bg-amber/60'}`} />
        <span className="truncate min-w-0">{contextLabel}</span>
      </span>

      {/* Right: Keyboard shortcuts + Active Windows */}
      <div className="flex items-center gap-1">
      <div className="relative">
        <button
          onClick={() => { onOpenPalette?.(); dismissSearchCallout() }}
          title="Search (Cmd+K)"
          className="flex items-center gap-1.5 h-7 px-2 border border-border bg-surface-raised hover:border-neon-cyan/50 hover:bg-surface transition-colors select-none text-text-muted hover:text-text"
        >
          <Search className="w-3 h-3 shrink-0" />
          <span className="text-xs hidden sm:inline">Search</span>
          <kbd className="hidden sm:inline text-[10px] border border-border/50 px-1 rounded">⌘K</kbd>
        </button>
        {showSearchCallout && (
          <div className="absolute right-0 top-full mt-1 z-[300] w-56 border border-neon-cyan/40 bg-surface-raised p-2 shadow-lg text-xs">
            <p className="text-text-muted mb-1">
              New: <span className="text-neon-cyan">Command Palette</span> — search windows, roll dice, control combat.
            </p>
            <button onClick={dismissSearchCallout} className="text-text-muted/50 hover:text-text-muted underline">
              Dismiss
            </button>
          </div>
        )}
      </div>
      {activeCampaign && (
        <button
          onClick={() => setQuickViewOpen(!quickViewOpen)}
          title="Character quick view"
          aria-label="Character quick view"
          aria-expanded={quickViewOpen}
          className="md:hidden flex items-center justify-center w-8 h-7 border border-border bg-surface-raised text-text-muted hover:text-text hover:border-neon-cyan/50 transition-colors"
        >
          <User className="w-3.5 h-3.5" />
        </button>
      )}
      <div ref={panelRef} className="relative">
        <button
          onClick={() => setPanelOpen((v) => !v)}
          title="Active Windows"
          className="relative flex items-center justify-center w-8 h-7 border border-border bg-surface-raised hover:border-neon-cyan/50 hover:bg-surface transition-colors select-none group"
        >
          {/* Window chrome miniature */}
          <div className="w-5 h-4 border border-text-muted/40 group-hover:border-neon-cyan/60 transition-colors overflow-hidden flex flex-col">
            <div className="h-1 bg-text-muted/20 group-hover:bg-neon-cyan/20 transition-colors shrink-0" />
            <div className="flex-1 bg-transparent" />
          </div>
          {/* Count badge */}
          {windows.length > 0 && (
            <span className="absolute -top-1 -right-1 flex items-center justify-center w-3.5 h-3.5 rounded-full bg-neon-cyan text-void text-[9px] font-bold leading-none">
              {windows.length}
            </span>
          )}
        </button>

        <ActiveWindowsPanel open={panelOpen} onClose={() => setPanelOpen(false)} />
      </div>
      </div>
    </div>
  )
}
