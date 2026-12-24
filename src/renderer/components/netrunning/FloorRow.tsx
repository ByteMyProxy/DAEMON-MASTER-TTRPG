import { motion } from 'framer-motion'

interface FloorRowProps {
  level: string
  floorType: string
  content: string | null
  /** `next` is one step away but not seen: its contents stay hidden. */
  status: 'cleared' | 'revealed' | 'active' | 'scouted' | 'next' | 'bypassed'
  /** Said once the floor has been seen. */
  password?: 'OPEN' | 'CLOSED'
  isCurrent?: boolean
  /** Given only when the runner can move there now. */
  onClick?: () => void
}

const STATUS_CONFIG: Record<FloorRowProps['status'], { color: string; label: string }> = {
  cleared: { color: '#2A5A3A', label: 'CLEARED' },
  revealed: { color: '#00BFFF', label: 'REVEALED' },
  active: { color: '#FF2040', label: 'ACTIVE' },
  scouted: { color: '#FF6B00', label: 'SCOUTED' },
  next: { color: '#4A7A9A', label: 'NEXT' },
  bypassed: { color: '#FF6B00', label: 'BYPASSED' },
}

export function FloorRow({ level, floorType, content, status, password, isCurrent, onClick }: FloorRowProps) {
  const cfg = STATUS_CONFIG[status]
  const showChrome = isCurrent ?? (status === 'active')
  const isHidden = status === 'next'
  const isScouted = status === 'scouted'
  const isBypassed = status === 'bypassed'

  const rowContent = (
    <>
      {/* Line 1: arrow + level + floor type + status badge */}
      <div className="flex items-center">
        <span className="w-[10px] shrink-0 text-center" style={{ color: cfg.color }}>
          {showChrome ? '\u25B6' : ''}
        </span>
        <span className="w-[28px] shrink-0 text-[#D4EEF8] font-semibold text-center">{level}</span>
        <span className="flex-1 text-[#0066AA] uppercase tracking-[0.05em]">
          {isHidden ? '\u2588\u2588\u2588\u2588\u2588\u2588\u2588' : floorType.replace(/_/g, ' ')}
        </span>
        <span
          className="text-[10px] font-semibold tracking-[0.1em] uppercase px-1.5 py-0.5 rounded-sm ml-1 shrink-0"
          style={{
            color: cfg.color,
            backgroundColor: `${cfg.color}15`,
            border: `1px solid ${cfg.color}30`,
          }}
        >
          {cfg.label}
        </span>
      </div>

      {/* Line 2: content indented under level column */}
      <div className="pl-[38px] leading-[1.3] pb-[1px]">
        <span
          className="break-words"
          style={{
            color: isHidden ? '#2A4A5C' : (isScouted || isBypassed) ? '#FF6B00' : '#4A7A9A',
            fontStyle: (isScouted || isBypassed) ? 'italic' : 'normal',
          }}
        >
          {isHidden
            ? '\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588'
            : [password, content].filter(Boolean).join(' | ') || '\u2014'}
        </span>
      </div>
    </>
  )

  return (
    <motion.div
      initial={{ opacity: 0, x: -8 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.3 }}
      className="text-xs font-['JetBrains_Mono',monospace] rounded-sm"
      style={{
        borderLeft: showChrome ? `2px solid ${cfg.color}` : '2px solid transparent',
        backgroundColor: showChrome ? `${cfg.color}0A` : 'transparent',
        outline: onClick ? `1px dashed ${cfg.color}80` : 'none',
        outlineOffset: '-1px',
      }}
    >
      {onClick ? (
        // Native button bypasses Framer Motion drag pointer-event capture on the parent window
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClick}
          title="Move to this floor"
          className="block w-full text-left py-[3px] px-[4px] bg-transparent border-0 cursor-pointer active:scale-95 transition-transform"
        >
          {rowContent}
        </button>
      ) : (
        <div className="py-[3px] px-[4px]">{rowContent}</div>
      )}
    </motion.div>
  )
}
