import type { ComponentType } from 'react'
import { COMPONENT_DEFAULTS } from '@/state/windowManagerStore'
import { ChatPanel } from '@/components/layout/ChatPanel'
import { CharacterPage } from '@/pages/CharacterPage'
import { CombatPage } from '@/pages/CombatPage'
import { NetrunningPage } from '@/pages/NetrunningPage'
import { AgentPage } from '@/pages/AgentPage'
import { DashboardPage } from '@/pages/DashboardPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { SourcebooksPage } from '@/pages/SourcebooksPage'
import { SourcebookCachePage } from '@/pages/SourcebookCachePage'
import { SourcebookCatalogPage } from '@/pages/SourcebookCatalogPage'
import { MissionsPage } from '@/pages/MissionsPage'
import { WorldPage } from '@/pages/WorldPage'
import { ReputationPage } from '@/pages/ReputationPage'
import { CreateCampaignWindow } from '@/components/dashboard/CreateCampaignWindow'
import { AssignCharacterWindow } from '@/components/character/AssignCharacterWindow'
import { AdjustEBWindow } from '@/components/market/AdjustEBWindow'
import { KeyboardShortcutsPage } from '@/pages/KeyboardShortcutsPage'
import { SourcebookAuditPage } from '@/pages/SourcebookAuditPage'
import { MapsPage } from '@/pages/MapsPage'
import { DiceTrayPanel } from '@/components/layout/DiceTrayPanel'
import { ArchitectureGeneratorWindow } from '@/components/netrunning/ArchitectureGeneratorWindow'
import { NetrunningWindow } from '@/components/netrunning/NetrunningWindow'
import { JournalWindow } from '@/components/journal/JournalWindow'
import { NpcPage } from '@/pages/NpcPage'
import { PlayerIpWindow } from '@/components/ip/PlayerIpWindow'
import { SessionPlannerWindow } from '@/components/session/SessionPlannerWindow'

export type ComponentKey =
  | 'chat'
  | 'combat'
  | 'character'
  | 'netrunning'
  | 'agent'
  | 'dashboard'
  | 'settings'
  | 'sourcebooks'
  | 'sourcebookCache'
  | 'sourcebookCatalog'
  | 'sourcebookAudit'
  | 'maps'
  | 'missions'
  | 'world'
  | 'reputation'
  | 'createCampaign'
  | 'assignCharacter'
  | 'adjustEB'
  | 'keyboardShortcuts'
  | 'diceTray'
  | 'architectureGenerator'
  | 'netrunningWindow'
  | 'journal'
  | 'npc'
  | 'playerIp'
  | 'sessionPlanner'

// Populated by registerComponents() — imported by WindowFrame
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const COMPONENT_REGISTRY: Record<string, ComponentType<any>> = {}

// Import flow:
//   componentRegistry.ts imports COMPONENT_DEFAULTS from windowManagerStore.ts (mutates it)
//   WindowFrame.tsx imports COMPONENT_REGISTRY from componentRegistry.ts
//   windowManagerStore.ts never imports from registry (no circular dependency)
//
// Called once from DesktopShell on mount (useEffect → registerComponents())
export function registerComponents() {
  // Lazy-import all page components to avoid circular deps at module load time
  // Each import populates both COMPONENT_REGISTRY (the component) and
  // COMPONENT_DEFAULTS (the sizing + allowedProps metadata)

  const defaults: Record<
    ComponentKey,
    {
      title: string
      defaultWidth: number
      defaultHeight: number
      minWidth: number
      minHeight: number
      allowedProps?: string[]
    }
  > = {
    chat: {
      title: 'Chat',
      defaultWidth: 480,
      defaultHeight: 700,
      minWidth: 320,
      minHeight: 400,
      allowedProps: [],
    },
    character: {
      title: 'Dossier',
      defaultWidth: 900,
      defaultHeight: 700,
      minWidth: 500,
      minHeight: 400,
      allowedProps: ['defaultTab', 'campaignId', 'characterId', 'opened'],
    },
    combat: {
      title: 'Combat',
      defaultWidth: 800,
      defaultHeight: 600,
      minWidth: 500,
      minHeight: 400,
      allowedProps: [],
    },
    netrunning: {
      title: 'Netrunning',
      defaultWidth: 900,
      defaultHeight: 650,
      minWidth: 600,
      minHeight: 400,
      allowedProps: [],
    },
    agent: {
      title: 'Agent',
      defaultWidth: 760,
      defaultHeight: 600,
      minWidth: 400,
      minHeight: 300,
      allowedProps: [],
    },
    dashboard: {
      title: 'Session Hub',
      defaultWidth: 800,
      defaultHeight: 600,
      minWidth: 500,
      minHeight: 400,
      allowedProps: [],
    },
    settings: {
      title: 'Settings',
      defaultWidth: 600,
      defaultHeight: 500,
      minWidth: 400,
      minHeight: 300,
      allowedProps: [],
    },
    sourcebooks: {
      title: 'Sourcebooks',
      defaultWidth: 900,
      defaultHeight: 650,
      minWidth: 500,
      minHeight: 400,
      allowedProps: [],
    },
    sourcebookCache: {
      title: 'Sourcebook Cache',
      defaultWidth: 800,
      defaultHeight: 600,
      minWidth: 500,
      minHeight: 400,
      allowedProps: [],
    },
    sourcebookCatalog: {
      title: 'Sourcebook Catalog',
      defaultWidth: 900,
      defaultHeight: 650,
      minWidth: 500,
      minHeight: 400,
      allowedProps: ['itemKey', 'itemName'],
    },
    sourcebookAudit: {
      title: 'Sourcebook Audit',
      defaultWidth: 900,
      defaultHeight: 650,
      minWidth: 600,
      minHeight: 400,
      allowedProps: [],
    },
    maps: {
      title: 'Location Maps',
      defaultWidth: 960,
      defaultHeight: 680,
      minWidth: 600,
      minHeight: 400,
      allowedProps: [],
    },
    missions: {
      title: 'Missions',
      defaultWidth: 700,
      defaultHeight: 550,
      minWidth: 400,
      minHeight: 300,
      allowedProps: ['missionId', 'opened'],
    },
    world: {
      title: 'World',
      defaultWidth: 700,
      defaultHeight: 550,
      minWidth: 400,
      minHeight: 300,
      allowedProps: ['npcName', 'entityId', 'opened'],
    },
    reputation: {
      title: 'Reputation',
      defaultWidth: 700,
      defaultHeight: 640,
      minWidth: 400,
      minHeight: 640,
      allowedProps: [],
    },
    createCampaign: {
      title: 'New Campaign',
      defaultWidth: 480,
      defaultHeight: 480,
      minWidth: 380,
      minHeight: 380,
      allowedProps: [],
    },
    assignCharacter: {
      title: 'Assign Character',
      defaultWidth: 400,
      defaultHeight: 360,
      minWidth: 360,
      minHeight: 320,
      allowedProps: ['campaignId'],
    },
    adjustEB: {
      title: 'Adjust Eurodollars',
      defaultWidth: 400,
      defaultHeight: 440,
      minWidth: 360,
      minHeight: 380,
      allowedProps: ['characterId'],
    },
    keyboardShortcuts: {
      title: 'Keyboard Shortcuts',
      defaultWidth: 680,
      defaultHeight: 560,
      minWidth: 480,
      minHeight: 400,
      allowedProps: [],
    },
    diceTray: {
      title: 'Dice Tray',
      defaultWidth: 450,
      defaultHeight: 560,
      minWidth: 380,
      minHeight: 400,
      allowedProps: [],
    },
    architectureGenerator: {
      title: 'Architecture Generator',
      defaultWidth: 480,
      defaultHeight: 580,
      minWidth: 420,
      minHeight: 480,
      allowedProps: [],
    },
    netrunningWindow: {
      title: 'NETWATCH — Active Dive',
      defaultWidth: 1100,
      defaultHeight: 700,
      minWidth: 900,
      minHeight: 560,
      allowedProps: [],
    },
    journal: {
      title: 'Journal',
      defaultWidth: 820,
      defaultHeight: 620,
      minWidth: 560,
      minHeight: 400,
      allowedProps: [],
    },
    npc: {
      title: 'NPCs',
      defaultWidth: 900,
      defaultHeight: 650,
      minWidth: 500,
      minHeight: 400,
      allowedProps: ['npcId', 'defaultTab', 'opened'],
    },
    playerIp: {
      title: 'Player IP',
      defaultWidth: 520,
      defaultHeight: 560,
      minWidth: 380,
      minHeight: 400,
      allowedProps: [],
    },
    sessionPlanner: {
      title: 'Session Planner',
      defaultWidth: 640,
      defaultHeight: 640,
      minWidth: 400,
      minHeight: 400,
      allowedProps: [],
    },
  }

  // Populate COMPONENT_DEFAULTS (shared object in windowManagerStore)
  for (const [key, meta] of Object.entries(defaults)) {
    COMPONENT_DEFAULTS[key] = meta
  }

  const pages = {
    chat: ChatPanel,
    character: CharacterPage,
    combat: CombatPage,
    netrunning: NetrunningPage,
    agent: AgentPage,
    dashboard: DashboardPage,
    settings: SettingsPage,
    sourcebooks: SourcebooksPage,
    sourcebookCache: SourcebookCachePage,
    sourcebookCatalog: SourcebookCatalogPage,
    sourcebookAudit: SourcebookAuditPage,
    maps: MapsPage,
    missions: MissionsPage,
    world: WorldPage,
    reputation: ReputationPage,
    createCampaign: CreateCampaignWindow,
    assignCharacter: AssignCharacterWindow,
    adjustEB: AdjustEBWindow,
    keyboardShortcuts: KeyboardShortcutsPage,
    diceTray: DiceTrayPanel,
    architectureGenerator: ArchitectureGeneratorWindow,
    netrunningWindow: NetrunningWindow,
    journal: JournalWindow,
    npc: NpcPage,
    playerIp: PlayerIpWindow,
    sessionPlanner: SessionPlannerWindow,
  }

  for (const [key, component] of Object.entries(pages)) {
    COMPONENT_REGISTRY[key] = component
  }
}
