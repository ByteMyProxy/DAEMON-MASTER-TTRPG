import { MessageSquare, Users, Bot, Swords, Cpu, LayoutDashboard } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

export interface DesktopIconConfig {
  componentKey: string
  label: string
  Icon: LucideIcon
}

export const DESKTOP_ICONS: DesktopIconConfig[] = [
  { componentKey: 'dashboard', label: 'Session Hub', Icon: LayoutDashboard },
  { componentKey: 'chat', label: 'Chat', Icon: MessageSquare },
  { componentKey: 'character', label: 'Dossier', Icon: Users },
  { componentKey: 'agent', label: 'Agent', Icon: Bot },
  { componentKey: 'combat', label: 'Combat', Icon: Swords },
  { componentKey: 'netrunning', label: 'Netrunning', Icon: Cpu },
]
