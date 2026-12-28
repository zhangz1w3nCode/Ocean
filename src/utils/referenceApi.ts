import type {
  AssetKind,
  ReferenceGraphData,
  ReferenceImpactData,
  ReferenceNode,
} from '../types'
import i18n from '../i18n'

const requiredApi = () => {
  const api = window.electronAPI
  if (!api?.referenceIn || !api.referenceOut || !api.referenceGraph || !api.referenceImpact) {
    throw new Error(i18n.t('app:referenceErrors.unsupported'))
  }
  return api
}

const unwrap = <T>(result: { success: boolean; data?: T; error?: string }, fallback: T): T => {
  if (!result.success) throw new Error(result.error || i18n.t('app:referenceErrors.failed'))
  return result.data ?? fallback
}

// 这些方法不做内存缓存：每次调用都走主进程重新扫描线上 .ocean。
export async function fetchReferenceIn(kind: AssetKind, name: string): Promise<ReferenceNode[]> {
  const result = await requiredApi().referenceIn(kind, name)
  return unwrap(result, [])
}

export async function fetchReferenceOut(kind: AssetKind, name: string): Promise<ReferenceNode[]> {
  const result = await requiredApi().referenceOut(kind, name)
  return unwrap(result, [])
}

export async function fetchReferenceGraph(options?: {
  center?: { kind: AssetKind; name: string }
  depth?: number
}): Promise<ReferenceGraphData> {
  const result = await requiredApi().referenceGraph(options)
  return unwrap(result, { nodes: [], edges: [] })
}

export async function fetchReferenceImpact(kind: AssetKind, name: string): Promise<ReferenceImpactData> {
  const result = await requiredApi().referenceImpact(kind, name)
  return unwrap(result, { count: 0, references: [] })
}
