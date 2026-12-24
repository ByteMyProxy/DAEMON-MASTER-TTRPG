import { useNetrunningStore } from '@/state/netrunningStore'

/**
 * One Scanner check (#572, Core PDF p.200): a Meat Action, with or without a run. The server rolls it; what the check finds
 * is the GM's call, so the answer goes into the chat and this only lists what has been placed in the campaign.
 */
export function ScannerButton({ campaignId, blocked = null }: { campaignId: string; blocked?: string | null }) {
  const scan = useNetrunningStore((s) => s.scan)
  const loading = useNetrunningStore((s) => s.loading)
  const report = useNetrunningStore((s) => s.lastScan)
  const error = useNetrunningStore((s) => s.scanError)
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={() => void scan(campaignId)}
        disabled={loading || blocked !== null || !campaignId}
        title={blocked ?? undefined}
        className="flex items-center gap-2 px-2 py-1 rounded-sm text-left hover:bg-[#152233]/50 transition-colors group w-full disabled:opacity-50"
      >
        <span className="font-['Rajdhani',sans-serif] text-xs font-semibold text-[#D4EEF8] tracking-[0.05em] w-[70px] shrink-0 group-hover:text-[#00BFFF] transition-colors">
          Scanner
        </span>
        <span className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] flex-1 truncate">
          Find access points and Architectures near you
        </span>
        <span className="text-[10px] font-bold tracking-[0.1em] px-1 py-0.5 rounded-sm shrink-0 text-[#FF6B00] bg-[#FF6B00]/10 border border-[#FF6B00]/30">
          MEAT
        </span>
        <span className="text-[10px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] tracking-[0.05em] w-[130px] shrink-0 text-right">
          Interface, no DV
        </span>
      </button>
      {error && <div role="alert" className="px-2 text-[11px] text-[#FF2040]">{error}</div>}
      {report && (
        <div role="status" className="px-2 pb-1 text-[11px] text-[#8BBFD4]">
          <span className="font-semibold text-[#D4EEF8]">Scanner {report.total}. </span>
          {report.architectures.length > 0
            ? `Placed in this campaign: ${report.architectures.map((a) => a.display ?? a.name).join(', ')}. The GM decides which of these, and which access points, your check finds. Send the roll in the chat.`
            : 'The GM has placed no Architecture yet. Send the roll in the chat and ask what is there.'}
        </div>
      )}
    </div>
  )
}
