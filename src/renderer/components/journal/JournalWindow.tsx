import { useState } from 'react'
import { useCampaignStore } from '@/state/campaignStore'
import { GeneralJournalTab } from './GeneralJournalTab'
import { NetrunJournalTab } from './NetrunJournalTab'

type Tab = 'general' | 'netrun'

export function JournalWindow() {
  const [tab, setTab] = useState<Tab>('general')
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id ?? '')

  if (!campaignId) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-zinc-500 italic">
        No active campaign
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full overflow-hidden bg-zinc-950 text-zinc-200">
      {/* Tab bar */}
      <div className="flex border-b border-zinc-700 bg-zinc-900 shrink-0">
        {(['general', 'netrun'] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-xs font-mono uppercase tracking-wider transition-colors ${
              tab === t
                ? 'text-cyan-400 border-b-2 border-cyan-500 bg-zinc-800'
                : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            {t === 'general' ? 'General' : 'Netrun'}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-hidden">
        {tab === 'general' && <GeneralJournalTab campaignId={campaignId} />}
        {tab === 'netrun'   && <NetrunJournalTab key={campaignId} campaignId={campaignId} />}
      </div>
    </div>
  )
}
