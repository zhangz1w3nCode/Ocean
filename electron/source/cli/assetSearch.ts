import { rawOut, printJson, UsageError } from './common'
import { wrapBlock } from './ui'
import { searchAssetsFromIndex, type AssetSearchResult } from '../../core/asset-index-search'
import { resolveCliUserDataDir } from '../../core/asset-index-config'
import type { AssetKind } from '../../core/review-paths'

export interface AssetSearchArgs {
  positional: string[]
  flags: Record<string, string | boolean>
}

export const parseSearchTop = (value: string | boolean | undefined): number => {
  if (value === undefined) return 5
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new UsageError('--top 必须是 0–200 的整数')
  }
  const top = Number(value)
  if (!Number.isInteger(top) || top < 0 || top > 200) {
    throw new UsageError('--top 必须是 0–200 的整数')
  }
  return top
}

export const parseSearchContext = (value: string | boolean | undefined): number => {
  if (value === undefined) return 2
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new UsageError('--context 必须是非负整数')
  }
  const context = Number(value)
  if (!Number.isInteger(context) || context < 0) {
    throw new UsageError('--context 必须是非负整数')
  }
  return context
}

const printSearchText = (results: AssetSearchResult[], label: string): void => {
  if (results.length === 0) {
    rawOut(`未找到匹配的${label}`)
    return
  }
  const lines: string[] = []
  for (const result of results) {
    const meta = Object.entries(result.metadata)
      .filter(([key]) => key !== 'name' && key !== 'summary')
      .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
      .join('  |  ')
    lines.push(`# ${result.name}  (${result.path})`)
    if (meta) lines.push(meta)
    if (result.summary) lines.push(`summary: ${result.summary}`)
    for (const match of result.matches) {
      for (const line of match.before) lines.push(`    ${line}`)
      lines.push(`  > (L${match.line}) ${match.text}`)
      for (const line of match.after) lines.push(`    ${line}`)
      lines.push('')
    }
    lines.push('')
  }
  rawOut(wrapBlock(lines.join('\n')).join('\n'))
}

const SEARCH_DISPLAY_LABEL: Record<string, string> = {
  agent: '智能体',
  node: '节点',
  skill: '技能',
  resource: '资源',
  knowledge: '知识',
  workflow: '工作流',
}

/** `ocean agent|node|skill|resource|knowledge|workflow search` 的共享输出层。 */
export function handleAssetSearch(
  root: string,
  kind: AssetKind,
  label: string,
  args: AssetSearchArgs,
): void {
  const query = args.positional[0]
  if (!query) throw new UsageError(`用法: ocean ${label} search <keyword> [--top N] [--context N] [--json] [--no-sync]`)
  const top = parseSearchTop(args.flags.top)
  const context = parseSearchContext(args.flags.context)
  const result = searchAssetsFromIndex({
    root,
    userDataDir: resolveCliUserDataDir(),
    kind,
    query,
    top,
    context,
    noSync: args.flags['no-sync'] === true,
  })
  if (result.stale) process.stderr.write('提示: stale=true，本次查询使用可能过期的索引\n')
  if (args.flags.json) printJson(result.results)
  else printSearchText(result.results, SEARCH_DISPLAY_LABEL[label] ?? label)
}
