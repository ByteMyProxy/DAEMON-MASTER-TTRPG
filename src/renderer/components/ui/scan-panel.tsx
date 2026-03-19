/* ── Shared scan-line primitives — extracted from CyberwareTab (#198) ──────── */
/* Used by: CyberwareTab, GearTab (#198), and future epic issues #197 / #200    */

export const SCAN_LINES =
  'repeating-linear-gradient(' +
  '0deg,transparent,transparent 2px,' +
  'rgba(0,240,255,0.018) 2px,rgba(0,240,255,0.018) 4px)';

export function ScanPanel({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`relative border border-[#00f0ff]/12 bg-[#0a0e14] rounded-sm overflow-hidden ${className}`}
      style={{ backgroundImage: SCAN_LINES }}
    >
      {children}
    </div>
  );
}

export function SectionLabel({ label, sub }: { label: string; sub?: string }) {
  return (
    <div className="flex items-baseline gap-2 px-3 py-1.5 border-b border-[#00f0ff]/8">
      <span
        className="text-[10px] font-semibold tracking-[0.22em] uppercase text-[#00f0ff]"
        style={{ fontFamily: "'Rajdhani', sans-serif" }}
      >
        {label}
      </span>
      {sub && (
        <span
          className="text-[9px] tracking-[0.1em] uppercase text-[#2a4a5a]"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          {sub}
        </span>
      )}
    </div>
  );
}
