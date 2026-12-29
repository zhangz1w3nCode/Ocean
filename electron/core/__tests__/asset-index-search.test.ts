import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { searchAssetsFromIndex } from '../asset-index-search'
import { updateAssetIndexConfig } from '../asset-index-config'

const dirs: string[] = []

const makeProject = (): { root: string; userDataDir: string } => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-index-search-'))
  dirs.push(base)
  const root = path.join(base, 'project')
  const userDataDir = path.join(base, 'userdata')
  fs.mkdirSync(path.join(root, '.ocean', 'knowledges'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.ocean', 'knowledges', 'guide.md'),
    [
      '---',
      'name: Name Only Match',
      'summary: Summary Only Match',
      '---',
      '',
      'Body contains INDEX_BODY_TOKEN for compatibility.',
      '',
    ].join('\n'),
    'utf-8',
  )
  return { root, userDataDir }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('CLI 资产搜索的 knowledge 兼容语义', () => {
  it('关闭索引时直读正文，路径相对 .ocean/knowledges，名称/摘要不参与命中', () => {
    const { root, userDataDir } = makeProject()

    const hit = searchAssetsFromIndex({
      root,
      userDataDir,
      kind: 'knowledges',
      query: 'INDEX_BODY_TOKEN',
    })
    expect(hit.source).toBe('direct')
    expect(hit.results).toHaveLength(1)
    expect(hit.results[0]).toMatchObject({ path: 'guide.md', name: 'Name Only Match' })

    const nameOnly = searchAssetsFromIndex({
      root,
      userDataDir,
      kind: 'knowledges',
      query: 'Name Only Match',
    })
    expect(nameOnly.results).toEqual([])
  })

  it('开启索引后仍只按正文命中，并返回与直读一致的相对路径/结果形状', () => {
    const { root, userDataDir } = makeProject()
    updateAssetIndexConfig(root, { enabled: true })

    const hit = searchAssetsFromIndex({
      root,
      userDataDir,
      kind: 'knowledges',
      query: 'INDEX_BODY_TOKEN',
    })
    expect(hit.source).toBe('index')
    expect(hit.results).toHaveLength(1)
    expect(hit.results[0]).toMatchObject({
      path: 'guide.md',
      name: 'Name Only Match',
      summary: 'Summary Only Match',
    })
    expect(Object.keys(hit.results[0]).sort()).toEqual(['matches', 'metadata', 'name', 'path', 'summary'])

    const nameOnly = searchAssetsFromIndex({
      root,
      userDataDir,
      kind: 'knowledges',
      query: 'Name Only Match',
      noSync: true,
    })
    expect(nameOnly.results).toEqual([])
  })
})
