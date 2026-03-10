import { create } from 'zustand'
import type { SnapZone } from './windowManagerStore'

interface SnapPreviewStore {
  zone: SnapZone
  setZone: (zone: SnapZone) => void
}

export const useSnapPreviewStore = create<SnapPreviewStore>((set) => ({
  zone: null,
  setZone: (zone) => set({ zone }),
}))
