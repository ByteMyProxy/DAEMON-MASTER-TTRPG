import { useEffect } from 'react'
import { useNetrunningStore } from '@/state/netrunningStore'
import { useCampaignStore } from '@/state/campaignStore'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { useWindowContext } from '@/components/layout/WindowFrame'

export function NetrunningPage() {
  const { windowId } = useWindowContext()
  const { fetchState } = useNetrunningStore()
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id ?? '')

  useEffect(() => {
    if (!campaignId) return
    void fetchState(campaignId).then(() => {
      const store = useWindowManagerStore.getState()
      const currentState = useNetrunningStore.getState().state
      if (currentState?.active) {
        store.openWindow('netrunningWindow')
      } else {
        store.openWindow('architectureGenerator')
      }
      store.closeWindow(windowId)
    })
  }, [campaignId, fetchState, windowId])

  return (
    <div className="flex-1 flex items-center justify-center bg-[#030810]">
      <div className="font-['Rajdhani',sans-serif] text-[10px] tracking-[0.2em] text-[#4A7A9A] uppercase">
        Initializing NETWATCH interface...
      </div>
    </div>
  )
}
