/**
 * 桌面端（Electron 主进程）统一写入入口。
 *
 * 单独放在 TS 而不是直接写在 launch.cjs 里，是为了让「桌面端保存 → 审核卡来源」这条链路
 * 可以被 vitest 直接覆盖（launch.cjs 依赖 electron，无法在测试进程里加载）。
 *
 * 关键约定：source 不传时交给 saveAsset 推断（线上存在 = update，否则 create）。
 * 历史实现里 9 个 IPC 处理器把 source 写死成 'update'，导致新建资产在审核卡上都显示「更新」（P2-1）。
 */
import { type SaveAssetInput, type SaveAssetResult, saveAsset } from '../../core/asset-write'
import { type AssetKind, isAssetKind } from '../../core/review-paths'
import type { QueueFile, QueueSource } from '../../core/review-queue'

export interface DesktopSaveInput {
  kind: string
  name: string
  files: QueueFile[]
  // 省略 = 按线上是否存在推断（推荐）；skills 新建路径显式传 'create' 保持原行为
  source?: QueueSource
  // 透传字段（技能编辑器草稿的 replaceScopes）
  replaceScopes?: string[]
}

export function saveAssetFromDesktop(root: string, input: DesktopSaveInput): SaveAssetResult {
  if (!input || !isAssetKind(String(input.kind))) {
    return { success: false, error: `未知资产类型: ${input?.kind}` }
  }
  const payload: SaveAssetInput = {
    kind: input.kind as AssetKind,
    name: input.name,
    files: input.files,
  }
  // 只有显式给出 source 才透传：undefined 会让 saveAsset 的推断分支失效
  if (input.source) payload.source = input.source
  if (Array.isArray(input.replaceScopes)) payload.replaceScopes = input.replaceScopes
  return saveAsset(root, payload)
}