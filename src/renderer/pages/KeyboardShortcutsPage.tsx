interface ShortcutRow {
  keys: string[]
  description: string
}

interface ShortcutGroup {
  heading: string
  shortcuts: ShortcutRow[]
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    heading: 'Navigation',
    shortcuts: [
      { keys: ['Cmd/Ctrl', 'K'], description: 'Open command palette' },
      { keys: ['Shift', '?'], description: 'Open this shortcuts window' },
    ],
  },
  {
    heading: 'Windows',
    shortcuts: [
      { keys: ['Drag title bar'], description: 'Move window' },
      { keys: ['Drag edge/corner'], description: 'Resize window' },
      { keys: ['Double-click title'], description: 'Maximize / restore window' },
      { keys: ['—'], description: 'Minimize to dock (click minimize button)' },
    ],
  },
  {
    heading: 'Command Palette',
    shortcuts: [
      { keys: ['↑ ↓'], description: 'Navigate results' },
      { keys: ['Enter'], description: 'Open selected window or expand result' },
      { keys: ['Esc'], description: 'Close palette' },
    ],
  },
  {
    heading: 'Chat',
    shortcuts: [
      { keys: ['Enter'], description: 'Send message' },
      { keys: ['Shift', 'Enter'], description: 'New line in message' },
    ],
  },
]

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono rounded border border-border bg-surface-raised text-text-muted leading-none">
      {children}
    </kbd>
  )
}

export function KeyboardShortcutsPage() {
  return (
    <div className="p-5 overflow-y-auto h-full space-y-6 text-sm">
      {SHORTCUT_GROUPS.map((group) => (
        <section key={group.heading}>
          <h3 className="text-xs font-mono uppercase tracking-widest text-amber/70 mb-3 border-b border-border pb-1">
            {group.heading}
          </h3>
          <table className="w-full">
            <tbody>
              {group.shortcuts.map((row) => (
                <tr key={row.description} className="border-b border-border/30 last:border-0">
                  <td className="py-1.5 pr-4 w-40">
                    <span className="flex flex-wrap items-center gap-1">
                      {row.keys.map((k, i) => (
                        <span key={i} className="flex items-center gap-1">
                          {i > 0 && <span className="text-text-muted/40 text-[10px]">+</span>}
                          <Kbd>{k}</Kbd>
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className="py-1.5 text-text-muted text-xs">{row.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  )
}
