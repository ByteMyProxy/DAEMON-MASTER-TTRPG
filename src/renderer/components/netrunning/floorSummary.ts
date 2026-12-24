import type { ICEStatus, NetFloor } from '@shared/types/netrun'
import { RUNNER } from '@shared/netrunning/abilities'

/** #395: tags of the real ICE statuses only (a Map: no prototype lookup on a stored string); destroyed shows no tag. */
const ICE_STATUS_TAG: ReadonlyMap<string, string> = new Map<ICEStatus, string>([
  ['active', 'ACTIVE'],
  ['bypassed', 'BYPSD'],
  ['derezzed', 'DRZD'],
])

export function summarizeFloor(floor: NetFloor): string | null {
  const parts: string[] = []
  if (floor.ice.length > 0) {
    const iceDesc = floor.ice.map((ic) => {
      const tag = ic.status === 'active' && ic.pursuing === true
        ? 'PRSNG'
        : (ICE_STATUS_TAG.get(ic.status) ?? '')
      return tag ? `${ic.name}[${tag}]` : ic.name
    })
    parts.push(iceDesc.join(', '))
  }
  if (floor.demon) parts.push(`${floor.demon.name}[${floor.demon.status === 'active' && floor.demon.waits_for !== undefined ? 'WAITING' : ICE_STATUS_TAG.get(floor.demon.status) ?? ''}]`)
  if (floor.identified) {
    parts.push(`${floor.files?.[0] ?? 'File'}: ${floor.data ?? 'the GM tells you'}`)
  } else if (floor.files && floor.files.length > 0) {
    parts.push(`Files: ${floor.files.length}`)
  }
  if (floor.broken) parts.push('OUT OF ORDER')
  else if (floor.control) parts.push(floor.control.by === RUNNER ? 'YOURS' : `held by ${floor.control.by}`)
  if (floor.controls && floor.controls.length > 0) {
    parts.push(`Controls: ${floor.controls.length}`)
  }
  return parts.length > 0 ? parts.join(' | ') : null
}
