import { useState, useEffect, useRef, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { apiClient } from '@/lib/api'
import { restoredSince } from '@/state/restoreRevisionStore'
import { useNetrunningStore } from '@/state/netrunningStore'
import type { ArchitectureFile, DiveLogEntry, KeyAction, LootEntry } from '@shared/types/netrun'

interface Props {
  campaignId: string
  name: string
  archFile: ArchitectureFile
  onNotesChange: (name: string, notes: string) => void
}

type DetailTab = 'log' | 'intel'

// ── Type metadata ─────────────────────────────────────────────────────────────

const ACTION_META: Record<string, { color: string; bg: string; label: string }> = {
  control_triggered: { color: '#00BFFF', bg: 'rgba(0,191,255,0.12)',   label: 'CTRL'  },
  backdoor_created:  { color: '#FFB300', bg: 'rgba(255,179,0,0.12)',    label: 'BKDR'  },
  virus_planted:     { color: '#00FF94', bg: 'rgba(0,255,148,0.12)',    label: 'VIRUS' },
  cloak_roll:        { color: '#C77DFF', bg: 'rgba(199,125,255,0.12)',  label: 'CLOAK' },
  pathfinder_used:   { color: '#4CC9F0', bg: 'rgba(76,201,240,0.12)',   label: 'PATH'  },
  eye_dee_used:      { color: '#FF85A1', bg: 'rgba(255,133,161,0.12)',  label: 'ID'    },
  file_copy:         { color: '#FFC300', bg: 'rgba(255,195,0,0.12)',    label: 'COPY'  },
  file_modify:       { color: '#FF6B35', bg: 'rgba(255,107,53,0.12)',   label: 'MOD'   },
  camera_bypass:     { color: '#48CAE4', bg: 'rgba(72,202,228,0.12)',   label: 'CAM'   },
  ice_derezzed:      { color: '#FF2040', bg: 'rgba(255,32,64,0.12)',    label: 'DEREZ' },
  ice_bypassed:      { color: '#FF6B00', bg: 'rgba(255,107,0,0.12)',    label: 'BYPSS' },
}

const DEFAULT_META = { color: '#8BBFD4', bg: 'rgba(139,191,212,0.08)', label: '???' }

function getActionMeta(type: string) {
  return ACTION_META[type] ?? DEFAULT_META
}

const LOOT_TIER_META: Record<string, { color: string; label: string }> = {
  street: { color: '#8BBFD4', label: 'STREET' },
  fixer:  { color: '#FFB300', label: 'FIXER'  },
  corpo:  { color: '#FF6B00', label: 'CORPO'  },
  critical: { color: '#FF2040', label: 'CRITICAL' },
}

const LOOT_TYPE_LABEL: Record<string, string> = {
  data_file:  'DATA',
  credentials: 'CRED',
  program:    'PROG',
  access_key: 'KEY',
}

// ── Corner bracket decoration ─────────────────────────────────────────────────

function CornerBrackets({ color, size = 6 }: { color: string; size?: number }) {
  const base = {
    position: 'absolute' as const,
    width: size,
    height: size,
    pointerEvents: 'none' as const,
  }
  return (
    <>
      <span style={{ ...base, top: -1, left: -1,   borderTop:    `1px solid ${color}`, borderLeft:   `1px solid ${color}` }} />
      <span style={{ ...base, top: -1, right: -1,   borderTop:    `1px solid ${color}`, borderRight:  `1px solid ${color}` }} />
      <span style={{ ...base, bottom: -1, left: -1,  borderBottom: `1px solid ${color}`, borderLeft:   `1px solid ${color}` }} />
      <span style={{ ...base, bottom: -1, right: -1, borderBottom: `1px solid ${color}`, borderRight:  `1px solid ${color}` }} />
    </>
  )
}

// ── Log tab sub-components ────────────────────────────────────────────────────

function KeyActionRow({ action, animate = false }: { action: KeyAction; animate?: boolean }) {
  const meta = getActionMeta(action.type)

  const row = (
    <div className="flex items-stretch overflow-hidden">
      <div
        className="w-[2px] shrink-0 self-stretch"
        style={{ background: action.success ? meta.color : '#FF2040', opacity: 0.5 }}
      />
      <div className="flex items-start gap-2 px-2 py-[3px] flex-1 min-w-0">
        <span
          className="shrink-0 text-[10px] font-['Rajdhani',sans-serif] font-semibold tracking-widest px-[5px] py-[1px] rounded-sm mt-[1px]"
          style={{ color: meta.color, background: meta.bg }}
        >
          {meta.label}
        </span>
        <span className="text-[10px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] shrink-0 mt-[1px]">
          F{action.floor} T{action.turn}
        </span>
        <span
          className="text-[11px] font-['JetBrains_Mono',monospace] leading-snug flex-1 min-w-0"
          style={{ color: action.success ? meta.color : '#FF2040' }}
        >
          {action.detail}
        </span>
        {!action.success && (
          <span className="shrink-0 text-[9px] text-[#FF2040] font-['Rajdhani',sans-serif] tracking-widest mt-[1px]">
            FAIL
          </span>
        )}
      </div>
    </div>
  )

  if (!animate) return row

  return (
    <motion.div
      initial={{ opacity: 0, x: -6, backgroundColor: meta.bg }}
      animate={{ opacity: 1, x: 0, backgroundColor: 'rgba(0,0,0,0)' }}
      transition={{ duration: 0.2, backgroundColor: { duration: 0.9 } }}
    >
      {row}
    </motion.div>
  )
}

function DiveEntry({ entry, idx, total }: { entry: DiveLogEntry; idx: number; total: number }) {
  const [open, setOpen] = useState(idx === 0)

  const outcomeColor = entry.outcome === 'safe' ? '#00FF94'
    : entry.outcome === 'unsafe' ? '#FF2040' : '#8BBFD4'
  const outcomeLabel = entry.outcome === 'safe' ? 'SAFE'
    : entry.outcome === 'unsafe' ? 'UNSAFE' : 'ABANDONED'

  const date = (() => {
    try { return new Date(entry.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) }
    catch { return entry.date }
  })()

  return (
    <div className="relative" style={{ border: '1px solid #0F1D2A' }}>
      <CornerBrackets color={outcomeColor} size={7} />

      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 px-3 py-2 hover:bg-[#0A1520] transition-colors text-left"
        style={{ background: open ? '#0D1A27' : 'transparent' }}
      >
        <span
          className="font-['Rajdhani',sans-serif] text-[11px] font-semibold tracking-widest px-[5px] py-[1px]"
          style={{ color: outcomeColor, background: `${outcomeColor}18` }}
        >
          {outcomeLabel}
        </span>
        <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#8BBFD4]">{date}</span>
        <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#4A7A9A]">T{entry.turn_count}</span>
        {entry.brain_damage_taken > 0 && (
          <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#FF2040]">
            −{entry.brain_damage_taken} BD
          </span>
        )}
        {entry.active_cloak_dv !== null && (
          <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#C77DFF]">
            Cloak DV {entry.active_cloak_dv}
          </span>
        )}
        <span className="ml-auto text-[9px] font-['JetBrains_Mono',monospace] text-[#2E4A5A]">
          {entry.key_actions.length}a · DIVE {total - idx}
        </span>
        <span className="text-[10px]" style={{ color: '#2E4A5A' }}>{open ? '▲' : '▼'}</span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="py-2 border-t space-y-0" style={{ borderColor: '#0F1D2A' }}>
              {entry.key_actions.length === 0 ? (
                <p className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] italic px-3">
                  No key actions logged.
                </p>
              ) : (
                entry.key_actions.map((action, ai) => (
                  <KeyActionRow key={ai} action={action} />
                ))
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ── Intel tab sub-components ──────────────────────────────────────────────────

function LootRow({ entry, animate = false }: { entry: LootEntry; animate?: boolean }) {
  const tier = entry.value_tier ? LOOT_TIER_META[entry.value_tier] : null
  const typeLabel = LOOT_TYPE_LABEL[entry.type] ?? entry.type.toUpperCase()
  const tierColor = tier?.color ?? '#4A7A9A'

  const row = (
    <div className="flex items-stretch overflow-hidden">
      {/* Left rail in tier color */}
      <div className="w-[2px] shrink-0 self-stretch" style={{ background: tierColor, opacity: 0.5 }} />
      <div className="px-2 py-[5px] flex-1 min-w-0 space-y-[3px]">
        {/* Row 1: type badge · target name · tier badge · hot indicator */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className="text-[9px] font-['Rajdhani',sans-serif] font-semibold tracking-widest px-[4px] py-[1px] rounded-sm"
            style={{ color: '#8BBFD4', background: 'rgba(139,191,212,0.1)' }}
          >
            {typeLabel}
          </span>
          <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#8BBFD4] font-semibold truncate flex-1 min-w-0">
            {entry.target}
          </span>
          {tier && (
            <span
              className="text-[9px] font-['Rajdhani',sans-serif] font-semibold tracking-widest px-[4px] py-[1px] rounded-sm shrink-0"
              style={{ color: tierColor, background: `${tierColor}18` }}
            >
              {tier.label}
            </span>
          )}
          {entry.hot && (
            <span
              className="text-[9px] font-['Rajdhani',sans-serif] font-semibold tracking-widest px-[4px] py-[1px] rounded-sm shrink-0"
              style={{ color: '#FF2040', background: 'rgba(255,32,64,0.12)' }}
            >
              HOT
            </span>
          )}
          <span className="text-[10px] font-['JetBrains_Mono',monospace] text-[#2E4A5A] shrink-0">
            F{entry.floor} T{entry.turn}
          </span>
        </div>
        {/* Row 2: summary */}
        <p className="text-[11px] font-['JetBrains_Mono',monospace] text-[#4A7A9A] leading-snug">
          {entry.summary}
        </p>
      </div>
    </div>
  )

  if (!animate) return row

  return (
    <motion.div
      initial={{ opacity: 0, x: -6, backgroundColor: `${tierColor}0D` }}
      animate={{ opacity: 1, x: 0, backgroundColor: 'rgba(0,0,0,0)' }}
      transition={{ duration: 0.25, backgroundColor: { duration: 0.9 } }}
    >
      {row}
    </motion.div>
  )
}

function DiveIntelEntry({ entry, idx, total }: { entry: DiveLogEntry; idx: number; total: number }) {
  const [open, setOpen] = useState(idx === 0)

  const outcomeColor = entry.outcome === 'safe' ? '#00FF94'
    : entry.outcome === 'unsafe' ? '#FF2040' : '#8BBFD4'
  const outcomeLabel = entry.outcome === 'safe' ? 'SAFE'
    : entry.outcome === 'unsafe' ? 'UNSAFE' : 'ABANDONED'

  const date = (() => {
    try { return new Date(entry.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) }
    catch { return entry.date }
  })()

  const loot = entry.loot_log ?? []

  if (loot.length === 0) return null

  return (
    <div className="relative" style={{ border: '1px solid #0F1D2A' }}>
      <CornerBrackets color={outcomeColor} size={7} />

      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 px-3 py-2 hover:bg-[#0A1520] transition-colors text-left"
        style={{ background: open ? '#0D1A27' : 'transparent' }}
      >
        <span
          className="font-['Rajdhani',sans-serif] text-[11px] font-semibold tracking-widest px-[5px] py-[1px]"
          style={{ color: outcomeColor, background: `${outcomeColor}18` }}
        >
          {outcomeLabel}
        </span>
        <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#8BBFD4]">{date}</span>
        <span className="ml-auto text-[9px] font-['JetBrains_Mono',monospace] text-[#2E4A5A]">
          {loot.length} item{loot.length !== 1 ? 's' : ''} · DIVE {total - idx}
        </span>
        <span className="text-[10px]" style={{ color: '#2E4A5A' }}>{open ? '▲' : '▼'}</span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="py-2 border-t divide-y" style={{ borderColor: '#0F1D2A', '--tw-divide-opacity': '1' } as React.CSSProperties}>
              {loot.map((item, li) => (
                <div key={li} style={{ borderColor: '#0A1520' }}>
                  <LootRow entry={item} />
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export function ArchitectureDetail({ campaignId, name, archFile, onNotesChange }: Props) {
  const [tab, setTab] = useState<DetailTab>('log')
  const [notes, setNotes] = useState(archFile.player_notes)
  const [saving, setSaving] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const netrunState = useNetrunningStore(s => s.state)
  const isActiveDive = !!(netrunState?.active && netrunState.architecture_name === name)
  const liveDiveLog = isActiveDive ? (netrunState?.current_dive_log ?? []) : []
  const liveLootLog = isActiveDive ? (netrunState?.current_loot_log ?? []) : []

  useEffect(() => {
    setNotes(archFile.player_notes)
  }, [name, archFile.player_notes])

  const handleNotesChange = useCallback((value: string) => {
    setNotes(value)
    onNotesChange(name, value)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    const restored = restoredSince()
    debounceRef.current = setTimeout(() => {
      if (restored()) return
      setSaving(true)
      void apiClient.patch(`/api/netrunning/${campaignId}/architecture/${name}/notes`, { notes: value })
        .finally(() => setSaving(false))
    }, 500)
  }, [campaignId, name, onNotesChange])

  const reversedDiveLogs = [...archFile.dive_logs].reverse()

  // Total loot count across all historical dives
  const totalHistoricalLoot = archFile.dive_logs.reduce((sum, d) => sum + (d.loot_log?.length ?? 0), 0)

  return (
    <div className="flex flex-col h-full overflow-hidden bg-[#07111A]">

      {/* Header */}
      <div className="px-4 py-3 border-b border-[#152233] bg-[#0B1826] flex items-center justify-between shrink-0">
        <div>
          <h3 className="font-['Rajdhani',sans-serif] text-sm font-semibold tracking-[0.12em] text-[#00BFFF] uppercase">
            {name}
          </h3>
          <p className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] mt-0.5">
            {archFile.dive_logs.length} dive{archFile.dive_logs.length !== 1 ? 's' : ''}
            {archFile.dive_logs.length > 0 && ` · Last: ${new Date(archFile.dive_logs.at(-1)!.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`}
          </p>
        </div>
        {isActiveDive && (
          <div className="flex items-center gap-1.5">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00FF94] opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-[#00FF94]" />
            </span>
            <span className="font-['Rajdhani',sans-serif] text-[11px] font-semibold tracking-widest text-[#00FF94] uppercase">
              Live
            </span>
          </div>
        )}
      </div>

      {(archFile.viruses?.length ?? 0) > 0 && (
        <section aria-label="Viruses" className="shrink-0 border-b border-[#152233] px-4 py-2 text-[11px] text-[#00FF94] font-['JetBrains_Mono',monospace]">
          {archFile.viruses!.map((v) => (
            <p key={v.id} className="break-words">Virus: {v.changes.map((c) => c.text).join('; ')} <span className="text-[#4A7A9A]">(DV {v.dv} to destroy)</span></p>
          ))}
        </section>
      )}

      {/* LOG / INTEL tabs */}
      <div className="flex shrink-0 border-b border-[#152233]" style={{ background: '#0B1826' }}>
        {([
          { id: 'log' as DetailTab,   label: 'LOG',   count: null },
          { id: 'intel' as DetailTab, label: 'INTEL', count: totalHistoricalLoot + liveLootLog.length },
        ] as { id: DetailTab; label: string; count: number | null }[]).map((t, idx) => {
          const isActive = tab === t.id
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className="flex items-center justify-center gap-1.5 px-4 py-2 transition-colors relative"
              style={{
                borderRight: idx === 0 ? '1px solid #152233' : 'none',
                background: isActive ? 'rgba(0,191,255,0.05)' : 'transparent',
              }}
            >
              <span
                className="font-['Rajdhani',sans-serif] text-[11px] font-semibold tracking-[0.15em] transition-colors"
                style={{ color: isActive ? '#00BFFF' : '#4A7A9A' }}
              >
                {t.label}
              </span>
              {t.count !== null && t.count > 0 && (
                <span
                  className="text-[9px] font-['JetBrains_Mono',monospace] px-[4px] py-[1px] rounded-sm leading-none"
                  style={{
                    color: isActive ? '#00BFFF' : '#4A7A9A',
                    background: isActive ? 'rgba(0,191,255,0.15)' : 'rgba(74,122,154,0.15)',
                  }}
                >
                  {t.count}
                </span>
              )}
              {isActive && (
                <motion.div
                  layoutId="arch-detail-tab-indicator"
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#00BFFF]"
                  transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                />
              )}
            </button>
          )
        })}
      </div>

      <div className="flex-1 overflow-y-auto">

        {/* ── LOG TAB ── */}
        <AnimatePresence mode="wait">
          {tab === 'log' && (
            <motion.div
              key="log"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.1 }}
            >
              {/* Live dive section */}
              <AnimatePresence>
                {isActiveDive && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="border-b border-[#152233] overflow-hidden relative"
                  >
                    {/* Scan sweep */}
                    <motion.div
                      className="absolute inset-x-0 pointer-events-none"
                      style={{
                        height: 64,
                        background: 'linear-gradient(to bottom, transparent, rgba(0,255,148,0.018), transparent)',
                        zIndex: 0,
                      }}
                      animate={{ y: ['-100%', '400%'] }}
                      transition={{ duration: 4, repeat: Infinity, ease: 'linear' }}
                    />

                    <div
                      className="relative px-3 py-2 flex items-center gap-2"
                      style={{ background: 'rgba(0,255,148,0.04)', borderBottom: '1px solid rgba(0,255,148,0.12)', zIndex: 1 }}
                    >
                      <span className="relative flex h-1.5 w-1.5 shrink-0">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00FF94] opacity-75" />
                        <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[#00FF94]" />
                      </span>
                      <span className="font-['Rajdhani',sans-serif] text-[11px] font-semibold tracking-[0.2em] uppercase text-[#00FF94]">
                        Current Dive
                      </span>
                      <motion.span
                        className="font-['JetBrains_Mono',monospace] text-[11px] text-[#00FF94]"
                        animate={{ opacity: [1, 0, 1] }}
                        transition={{ duration: 1.1, repeat: Infinity }}
                      >
                        ▋
                      </motion.span>
                      <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#4A7A9A] ml-1">
                        T{netrunState?.turn_number ?? 0}
                      </span>
                      <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#4A7A9A] ml-auto">
                        {liveDiveLog.length} action{liveDiveLog.length !== 1 ? 's' : ''}
                      </span>
                    </div>

                    <div className="py-1 min-h-[32px] relative" style={{ zIndex: 1 }}>
                      <AnimatePresence initial={false}>
                        {liveDiveLog.length === 0 ? (
                          <motion.p
                            key="live-empty"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] italic px-3 py-1"
                          >
                            Monitoring — no interface actions yet.
                          </motion.p>
                        ) : (
                          liveDiveLog.map((action, ai) => (
                            <KeyActionRow key={`live-${ai}`} action={action} animate />
                          ))
                        )}
                      </AnimatePresence>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Dive history */}
              <div className="p-3 space-y-2">
                {reversedDiveLogs.length > 0 && (
                  <>
                    <div className="flex items-center gap-2 py-1">
                      <div className="flex-1 h-px bg-[#152233]" />
                      <span className="font-['Rajdhani',sans-serif] text-[10px] text-[#4A7A9A] tracking-[0.2em] uppercase">
                        Archive
                      </span>
                      <div className="flex-1 h-px bg-[#152233]" />
                    </div>
                    {reversedDiveLogs.map((entry, idx) => (
                      <DiveEntry key={idx} entry={entry} idx={idx} total={reversedDiveLogs.length} />
                    ))}
                  </>
                )}
                {reversedDiveLogs.length === 0 && !isActiveDive && (
                  <p className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] italic py-2">
                    No completed dives recorded.
                  </p>
                )}
              </div>

              {/* Player notes */}
              <div className="px-3 pb-4 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-px bg-[#152233]" />
                  <span className="font-['Rajdhani',sans-serif] text-[10px] text-[#4A7A9A] tracking-[0.2em] uppercase">
                    Notes
                  </span>
                  <div className="flex-1 h-px bg-[#152233]" />
                </div>
                {saving && (
                  <span className="text-[10px] text-[#4A7A9A] font-['JetBrains_Mono',monospace]">Saving…</span>
                )}
                <textarea
                  className="w-full h-28 text-[11px] font-['JetBrains_Mono',monospace] text-[#8BBFD4] resize-none focus:outline-none p-2 rounded-sm"
                  style={{ background: '#0B1826', border: '1px solid #152233', caretColor: '#00BFFF' }}
                  onFocus={e => { e.currentTarget.style.borderColor = '#00BFFF40' }}
                  onBlur={e => { e.currentTarget.style.borderColor = '#152233' }}
                  placeholder="Architecture notes…"
                  value={notes}
                  onChange={(e) => handleNotesChange(e.target.value)}
                />
                {notes.trim().length > 0 && (
                  <div
                    className="rounded-sm p-3 text-xs prose prose-invert prose-sm max-w-none"
                    style={{ background: '#0B1826', border: '1px solid #152233' }}
                  >
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{notes}</ReactMarkdown>
                  </div>
                )}
              </div>
            </motion.div>
          )}

          {/* ── INTEL TAB ── */}
          {tab === 'intel' && (
            <motion.div
              key="intel"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.1 }}
            >
              {/* Live loot section */}
              <AnimatePresence>
                {isActiveDive && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="border-b border-[#152233] overflow-hidden relative"
                  >
                    <motion.div
                      className="absolute inset-x-0 pointer-events-none"
                      style={{
                        height: 64,
                        background: 'linear-gradient(to bottom, transparent, rgba(0,255,148,0.018), transparent)',
                        zIndex: 0,
                      }}
                      animate={{ y: ['-100%', '400%'] }}
                      transition={{ duration: 4, repeat: Infinity, ease: 'linear' }}
                    />

                    <div
                      className="relative px-3 py-2 flex items-center gap-2"
                      style={{ background: 'rgba(0,255,148,0.04)', borderBottom: '1px solid rgba(0,255,148,0.12)', zIndex: 1 }}
                    >
                      <span className="relative flex h-1.5 w-1.5 shrink-0">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00FF94] opacity-75" />
                        <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[#00FF94]" />
                      </span>
                      <span className="font-['Rajdhani',sans-serif] text-[11px] font-semibold tracking-[0.2em] uppercase text-[#00FF94]">
                        Current Dive
                      </span>
                      <motion.span
                        className="font-['JetBrains_Mono',monospace] text-[11px] text-[#00FF94]"
                        animate={{ opacity: [1, 0, 1] }}
                        transition={{ duration: 1.1, repeat: Infinity }}
                      >
                        ▋
                      </motion.span>
                      <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#4A7A9A] ml-auto">
                        {liveLootLog.length} item{liveLootLog.length !== 1 ? 's' : ''} extracted
                      </span>
                    </div>

                    <div className="py-1 min-h-[32px] relative divide-y" style={{ zIndex: 1, borderColor: '#0A1520' }}>
                      <AnimatePresence initial={false}>
                        {liveLootLog.length === 0 ? (
                          <motion.p
                            key="loot-empty"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] italic px-3 py-2"
                          >
                            Monitoring — no intel extracted yet.
                          </motion.p>
                        ) : (
                          liveLootLog.map((item, li) => (
                            <LootRow key={`live-loot-${li}`} entry={item} animate />
                          ))
                        )}
                      </AnimatePresence>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Historical intel archive */}
              <div className="p-3 space-y-2">
                {reversedDiveLogs.some(d => (d.loot_log?.length ?? 0) > 0) && (
                  <>
                    <div className="flex items-center gap-2 py-1">
                      <div className="flex-1 h-px bg-[#152233]" />
                      <span className="font-['Rajdhani',sans-serif] text-[10px] text-[#4A7A9A] tracking-[0.2em] uppercase">
                        Archive
                      </span>
                      <div className="flex-1 h-px bg-[#152233]" />
                    </div>
                    {reversedDiveLogs.map((entry, idx) => (
                      <DiveIntelEntry key={idx} entry={entry} idx={idx} total={reversedDiveLogs.length} />
                    ))}
                  </>
                )}
                {!reversedDiveLogs.some(d => (d.loot_log?.length ?? 0) > 0) && !isActiveDive && (
                  <p className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] italic py-2">
                    No intel extracted from this architecture yet.
                  </p>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

      </div>
    </div>
  )
}
