import { useState, useRef, useEffect } from 'react'
import { ChevronDown, RotateCcw, X, Check } from 'lucide-react'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import type { LayoutSnapshot, PersistedWindow, PersistedTabGroup } from '@/state/windowManagerStore'
import { validateBounds } from '@/lib/layout-persistence'
import {
  getProfiles,
  saveProfile,
  overwriteProfile,
  deleteProfile,
  resetToDefaults,
} from '@/lib/profile-storage'
import type { WorkspaceProfile } from '@/lib/profile-storage'

function currentSnapshot(): LayoutSnapshot {
  const { windows, tabGroups } = useWindowManagerStore.getState()
  const persistedWindows: PersistedWindow[] = windows.map((w) => ({
    componentKey: w.componentKey,
    x: w.x,
    y: w.y,
    width: w.width,
    height: w.height,
    minimized: w.minimized,
    maximized: w.maximized,
    snappedTo: w.snappedTo,
    restoreState: w.restoreState,
  }))
  const persistedGroups: PersistedTabGroup[] = tabGroups
    .map((g) => ({
      windowIndices: g.windowIds
        .map((wid) => windows.findIndex((w) => w.id === wid))
        .filter((idx) => idx !== -1),
      activeIndex: Math.max(0, g.windowIds.indexOf(g.activeId)),
    }))
    .filter((pg) => pg.windowIndices.length > 0)
  return { windows: persistedWindows, tabGroups: persistedGroups }
}

function applyProfile(
  profile: WorkspaceProfile,
  restoreLayout: (snapshot: LayoutSnapshot) => void,
): void {
  const validated: LayoutSnapshot = {
    windows: profile.snapshot.windows.map(validateBounds),
    tabGroups: profile.snapshot.tabGroups,
  }
  const { windows } = useWindowManagerStore.getState()
  windows.forEach((w) => useWindowManagerStore.getState().closeWindow(w.id))
  restoreLayout(validated)
}

export function ProfileMenu() {
  const [open, setOpen] = useState(false)
  const [profiles, setProfiles] = useState<WorkspaceProfile[]>(() => getProfiles())
  const [addingProfile, setAddingProfile] = useState(false)
  const [newProfileName, setNewProfileName] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const { restoreLayout } = useWindowManagerStore()

  useEffect(() => {
    if (!open) return
    function onClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [open])

  // Reset transient UI state when menu closes
  useEffect(() => {
    if (!open) {
      setAddingProfile(false)
      setNewProfileName('')
      setConfirmReset(false)
    }
  }, [open])

  function commitAdd() {
    const name = newProfileName.trim().slice(0, 64)
    if (!name) return
    saveProfile(name, currentSnapshot())
    setProfiles(getProfiles())
    setAddingProfile(false)
    setNewProfileName('')
    setOpen(false)
  }

  function commitReset() {
    resetToDefaults()
    setProfiles(getProfiles())
    setConfirmReset(false)
    setOpen(false)
  }

  const builtIns = profiles.filter((p) => p.isBuiltIn)
  const userProfiles = profiles.filter((p) => !p.isBuiltIn)

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-0.5 px-2 py-1 text-xs uppercase tracking-widest font-mono text-text-muted hover:text-text hover:bg-surface-raised transition-colors select-none"
      >
        Profiles
        <ChevronDown className="w-3 h-3" />
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1 z-50 min-w-52 rounded-none border border-border border-l-2 border-l-amber/50 bg-surface shadow-2xl overflow-hidden">
          {/* Add Profile — inline input or trigger button */}
          {addingProfile ? (
            <div className="px-3 py-1.5 flex items-center gap-1">
              <input
                autoFocus
                type="text"
                value={newProfileName}
                onChange={(e) => setNewProfileName(e.target.value.slice(0, 64))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitAdd()
                  if (e.key === 'Escape') { setAddingProfile(false); setNewProfileName('') }
                }}
                placeholder="Profile name"
                className="flex-1 min-w-0 bg-surface-raised border border-border text-xs text-text px-2 py-0.5 outline-none focus:border-amber/50 font-mono"
              />
              <button
                onClick={commitAdd}
                title="Save"
                className="p-0.5 border border-border hover:border-neon-cyan/50 text-text-muted hover:text-text transition-colors shrink-0"
              >
                <Check className="w-3 h-3" />
              </button>
              <button
                onClick={() => { setAddingProfile(false); setNewProfileName('') }}
                title="Cancel"
                className="p-0.5 border border-border hover:border-danger/50 text-text-muted hover:text-danger transition-colors shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => setAddingProfile(true)}
              className="w-full text-left px-3 py-1.5 text-xs text-text-muted hover:text-text hover:bg-surface-raised transition-colors"
            >
              + Add Profile
            </button>
          )}

          <div className="border-t border-border my-1" />

          {/* Built-in profiles */}
          {builtIns.map((profile) => (
            <ProfileRow
              key={profile.id}
              profile={profile}
              onApply={() => { applyProfile(profile, restoreLayout); setOpen(false) }}
              onOverwrite={() => { overwriteProfile(profile.id, currentSnapshot()); setProfiles(getProfiles()) }}
              onDelete={() => { deleteProfile(profile.id); setProfiles(getProfiles()) }}
            />
          ))}

          {/* Divider between built-ins and user profiles — only when user profiles exist */}
          {userProfiles.length > 0 && <div className="border-t border-border my-1" />}

          {/* User-created profiles */}
          {userProfiles.map((profile) => (
            <ProfileRow
              key={profile.id}
              profile={profile}
              onApply={() => { applyProfile(profile, restoreLayout); setOpen(false) }}
              onOverwrite={() => { overwriteProfile(profile.id, currentSnapshot()); setProfiles(getProfiles()) }}
              onDelete={() => { deleteProfile(profile.id); setProfiles(getProfiles()) }}
            />
          ))}

          <div className="border-t border-border my-1" />

          {/* Reset to defaults — inline confirmation or trigger button */}
          {confirmReset ? (
            <div className="px-3 py-1.5">
              <p className="text-[10px] text-text-muted mb-1.5">
                Restore deleted defaults? Custom profiles untouched.
              </p>
              <div className="flex gap-1">
                <button
                  onClick={commitReset}
                  className="flex-1 text-xs border border-border hover:border-danger/50 text-text-muted hover:text-danger py-0.5 transition-colors"
                >
                  Confirm
                </button>
                <button
                  onClick={() => setConfirmReset(false)}
                  className="flex-1 text-xs border border-border hover:border-neon-cyan/50 text-text-muted hover:text-text py-0.5 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setConfirmReset(true)}
              className="w-full text-left px-3 py-1.5 text-xs text-text-muted hover:text-text hover:bg-surface-raised transition-colors"
            >
              Reset to defaults
            </button>
          )}
        </div>
      )}
    </div>
  )
}

interface ProfileRowProps {
  profile: WorkspaceProfile
  onApply: () => void
  onOverwrite: () => void
  onDelete: () => void
}

function ProfileRow({ profile, onApply, onOverwrite, onDelete }: ProfileRowProps) {
  return (
    <div className="group flex items-center justify-between px-3 py-1.5 hover:bg-surface-raised transition-colors">
      <button
        onClick={onApply}
        className="flex-1 text-left text-xs text-text-muted hover:text-text transition-colors truncate"
      >
        {profile.name}
      </button>
      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          onClick={onOverwrite}
          title="Overwrite with current layout"
          className="p-0.5 border border-border hover:border-amber/50 text-text-muted hover:text-amber transition-colors shrink-0"
        >
          <RotateCcw className="w-3 h-3" />
        </button>
        <button
          onClick={onDelete}
          title="Delete profile"
          className="p-0.5 border border-border hover:border-danger/50 text-text-muted hover:text-danger transition-colors shrink-0"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    </div>
  )
}
