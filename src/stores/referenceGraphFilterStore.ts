import { create } from 'zustand'
import type { AssetKind } from '../types'
import { REFERENCE_FILTER_KIND_ORDER } from '../components/reference/referenceGraphModel'

export interface ReferenceGraphFilterState {
  /** 当前可见资产类型；空数组等价「清空」。 */
  visibleKinds: AssetKind[]
  /** 是否显示缺失目标节点（默认开）。 */
  showMissing: boolean
  toggleKind: (kind: AssetKind) => void
  selectAllKinds: () => void
  clearKinds: () => void
  setShowMissing: (show: boolean) => void
  resetFilter: () => void
}

const allKinds = (): AssetKind[] => [...REFERENCE_FILTER_KIND_ORDER]

/**
 * 引用图「显示资产类型 / 显示缺失目标」的会话内状态。
 * 不写盘：刷新页面或重启应用回到默认；仅在本次会话内跨子页切换、重进引用图时保持。
 */
export const useReferenceGraphFilterStore = create<ReferenceGraphFilterState>((set) => ({
  visibleKinds: allKinds(),
  showMissing: true,
  toggleKind: (kind) => set((state) => ({
    visibleKinds: state.visibleKinds.includes(kind)
      ? state.visibleKinds.filter((item) => item !== kind)
      : REFERENCE_FILTER_KIND_ORDER.filter((item) => item === kind || state.visibleKinds.includes(item)),
  })),
  selectAllKinds: () => set({ visibleKinds: allKinds() }),
  clearKinds: () => set({ visibleKinds: [] }),
  setShowMissing: (showMissing) => set({ showMissing }),
  resetFilter: () => set({ visibleKinds: allKinds(), showMissing: true }),
}))
