import { useState, useEffect, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { apiClient } from '@/lib/api'
import { useNetrunningStore } from '@/state/netrunningStore'
import { ArchitectureDetail } from './ArchitectureDetail'
import type { ArchitectureFile, DiveLogEntry } from '@shared/types/netrun'

interface ArchMeta {
  name: string
  dive_count: number
  last_visit: string | null
  last_outcome: DiveLogEntry['outcome'] | null
}

interface Props {
  campaignId: string
}

// ── Outcome pip ───────────────────────────────────────────────────────────────

function OutcomePip({ outcome }: { outcome: DiveLogEntry['outcome'] | null }) {
  if (!outcome) return null
  const color = outcome === 'safe' ? '#00FF94' : outcome === 'unsafe' ? '#FF2040' : '#4A7A9A'
  const label = outcome === 'safe' ? 'SAF' : outcome === 'unsafe' ? 'UNS' : 'ABN'
  return (
    <span
      className="text-[8px] font-['JetBrains_Mono',monospace] tracking-wider px-[4px] py-[1px] rounded-sm"
      style={{ color, background: `${color}16` }}
    >
      {label}
    </span>
  )
}

// ── Signal bars — dive count at a glance ──────────────────────────────────────

function SignalBars({ count }: { count: number }) {
  const filled = count === 0 ? 0 : count <= 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4
  const heights = [3, 5, 7, 9]
  return (
    <div className="flex items-end gap-[1.5px]" style={{ height: 10 }}>
      {heights.map((h, i) => (
        <div
          key={i}
          style={{
            width: 2,
            height: h,
            background: i < filled ? '#4A7A9A' : '#1A2D3A',
            borderRadius: 0.5,
          }}
        />
      ))}
    </div>
  )
}

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  } catch { return iso }
}

// ── Main component ────────────────────────────────────────────────────────────

export function NetrunJournalTab({ campaignId }: Props) {
  const [architectures, setArchitectures] = useState<ArchMeta[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [archFile, setArchFile] = useState<ArchitectureFile | null>(null)
  const [loading, setLoading] = useState(false)
  const [fileLoading, setFileLoading] = useState(false)

  const netrunState = useNetrunningStore(s => s.state)
  const activeDiveArch = netrunState?.active ? (netrunState.architecture_name ?? null) : null

  // Load architecture list
  useEffect(() => {
    if (!campaignId) return
    setLoading(true)
    void apiClient.get<{ architectures: ArchMeta[] }>(`/api/netrunning/${campaignId}/architectures-meta`)
      .then((data) => {
        setArchitectures(data.architectures)
        setSelected(prev => {
          if (prev) return prev
          if (netrunState?.active && netrunState.architecture_name) return netrunState.architecture_name
          return data.architectures[0]?.name ?? null
        })
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId])

  // Jump to active dive arch when a new dive starts
  useEffect(() => {
    if (activeDiveArch) setSelected(activeDiveArch)
  }, [activeDiveArch])

  // Load selected architecture file
  useEffect(() => {
    if (!selected || !campaignId) return
    let shown = true // a late answer for another one is dropped
    setFileLoading(true)
    setArchFile(null)
    void apiClient.get<ArchitectureFile>(`/api/netrunning/${campaignId}/architecture/${selected}/file`)
      .then((data) => { if (shown) setArchFile(data) })
      .catch(() => {})
      .finally(() => { if (shown) setFileLoading(false) })
    return () => { shown = false }
  }, [selected, campaignId])

  const handleNotesChange = useCallback((name: string, notes: string) => {
    setArchFile((prev) => prev ? { ...prev, player_notes: notes } : prev)
  }, [])

  return (
    <div className="flex h-full overflow-hidden bg-[#07111A]">

      {/* ── Left sidebar ──────────────────────────────────────────────────────── */}
      <div
        className="w-52 shrink-0 flex flex-col overflow-hidden"
        style={{ borderRight: '1px solid #152233' }}
      >
        {/* Sidebar header — styled as a system label */}
        <div
          className="px-3 py-2 shrink-0"
          style={{ borderBottom: '1px solid #152233', background: '#0B1826' }}
        >
          <div className="flex items-baseline gap-1.5">
            <span className="font-['JetBrains_Mono',monospace] text-[9px] text-[#2E4A5A] tracking-wider">SYS://</span>
            <span className="font-['Rajdhani',sans-serif] text-[10px] font-semibold tracking-[0.2em] text-[#4A7A9A] uppercase">
              ARCH_DB
            </span>
          </div>
          <div className="font-['JetBrains_Mono',monospace] text-[9px] text-[#2E4A5A] mt-[2px]">
            {architectures.length} node{architectures.length !== 1 ? 's' : ''} indexed
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading && (
            <div className="px-3 py-3 text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace]">
              Loading…
            </div>
          )}
          {!loading && architectures.length === 0 && (
            <div className="px-3 py-3 text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] italic">
              No architectures saved.
            </div>
          )}

          {architectures.map((arch) => {
            const isSelected = selected === arch.name
            const isLive = activeDiveArch === arch.name
            return (
              <button
                key={arch.name}
                onClick={() => setSelected(arch.name)}
                className="w-full text-left px-3 py-2.5 transition-colors relative overflow-hidden"
                style={{
                  borderBottom: '1px solid #0F1D2A',
                  background: isSelected
                    ? 'linear-gradient(90deg, rgba(0,191,255,0.07), transparent 80%)'
                    : 'transparent',
                  borderLeft: isSelected ? '2px solid #00BFFF' : '2px solid transparent',
                }}
              >
                {/* Live shimmer sweep */}
                {isLive && (
                  <motion.div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background: 'linear-gradient(90deg, transparent, rgba(0,255,148,0.04), transparent)',
                    }}
                    animate={{ x: ['-100%', '100%'] }}
                    transition={{ duration: 2.5, repeat: Infinity, ease: 'linear' }}
                  />
                )}

                {/* Row 1: pulse dot · arch name · outcome pip */}
                <div className="flex items-center gap-1.5 mb-[4px] relative">
                  {isLive && (
                    <span className="relative flex h-1.5 w-1.5 shrink-0">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00FF94] opacity-75" />
                      <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[#00FF94]" />
                    </span>
                  )}
                  <span
                    className="text-xs font-['JetBrains_Mono',monospace] truncate flex-1 leading-tight"
                    style={{ color: isSelected ? '#00BFFF' : isLive ? '#8BBFD4' : '#5A8A9A' }}
                  >
                    {arch.name}
                  </span>
                  <OutcomePip outcome={arch.last_outcome} />
                </div>

                {/* Row 2: signal bars · dive count · last visit · LIVE badge */}
                <div className="flex items-center gap-2 relative">
                  <SignalBars count={arch.dive_count} />
                  <span className="text-[10px] font-['JetBrains_Mono',monospace] text-[#2E4A5A]">
                    {arch.dive_count}
                  </span>
                  {arch.last_visit && (
                    <span className="text-[10px] font-['JetBrains_Mono',monospace] text-[#1E3040]">
                      {formatDate(arch.last_visit)}
                    </span>
                  )}
                  {isLive && (
                    <span className="text-[9px] font-['Rajdhani',sans-serif] font-semibold tracking-widest text-[#00FF94] ml-auto">
                      LIVE
                    </span>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      </div>

      {/* ── Main panel ───────────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-hidden">
        <AnimatePresence mode="wait">
          {!selected && (
            <motion.div
              key="empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex items-center justify-center h-full"
            >
              <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#2E4A5A] italic">
                Select an architecture
              </span>
            </motion.div>
          )}

          {selected && fileLoading && (
            <motion.div
              key="loading"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex items-center justify-center h-full"
            >
              <span className="text-[11px] font-['JetBrains_Mono',monospace] text-[#4A7A9A]">Loading…</span>
            </motion.div>
          )}

          {selected && !fileLoading && archFile && (
            <motion.div
              key={selected}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="h-full"
            >
              <ArchitectureDetail
                campaignId={campaignId}
                name={selected}
                archFile={archFile}
                onNotesChange={handleNotesChange}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

    </div>
  )
}
