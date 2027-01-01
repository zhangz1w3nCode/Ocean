import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const tmp = mkdtempSync(join(tmpdir(), 'ocean-registry-'))
// 桩在模块加载时读 OCEAN_USER_DATA，必须在 require 之前设置
process.env.OCEAN_USER_DATA = join(tmp, 'user-data')
// set-project-path 会写 ~/.ocean/cli-root（launch.cjs:79），重定向 HOME 避免污染真实 CLI 配置
process.env.HOME = tmp
// 测试中禁止触发 osascript 真实弹框
process.env.OCEAN_NO_DIALOG = '1'

const req = createRequire(import.meta.url)
const { handlers, ready } = req('./registry.cjs')

// 期望值从 launch.cjs 源码推导：handler 注册数应等于 ipcMain.handle 调用数。
// 硬编码计数会随 channel 增删过期（84 在任务模块合入后已过期为 91）。
const launchSrc = readFileSync(new URL('../launch.cjs', import.meta.url), 'utf-8')
const handleCallCount = (launchSrc.match(/ipcMain\.handle\(/g) || []).length

const call = (ch: string, ...args: unknown[]) => handlers.get(ch)!(null, ...args)

afterAll(() => { rmSync(tmp, { recursive: true, force: true }) })

describe('handler 注册表', () => {
  it('launch.cjs 的 handler 全部注册（数量与源码一致）', () => {
    expect(handlers.size).toBe(handleCallCount)
    for (const ch of ['set-project-path', 'save-node-file', 'run-agent-loop', 'subscribe-instance-detail', 'get-app-version']) {
      expect(handlers.has(ch)).toBe(true)
    }
  })

  it('ready resolve 后 handler 表仍然完整', async () => {
    await ready
    expect(handlers.size).toBe(handleCallCount)
  })

  it('纯 node 下完成 项目设置→保存→读取 真实落盘回路', async () => {
    const project = join(tmp, 'proj')
    mkdirSync(project, { recursive: true })

    const r1 = await call('set-project-path', project)
    expect(r1.success).toBe(true)
    expect(r1.projectName).toBe('proj')

    // 未开启审核托管时写入直落盘（托管开启后走队列，见 review 相关单测）
    const r2 = await call('save-node-file', 'reg-demo', '# registry demo\n')
    expect(r2.success).toBe(true)
    expect(r2.queued).toBe(false)

    const r3 = await call('load-node-file', 'reg-demo')
    expect(r3.success).toBe(true)
    expect(r3.content).toBe('# registry demo\n')

    // 落盘证据：真实文件系统
    expect(existsSync(join(project, '.ocean', 'nodes', 'reg-demo.md'))).toBe(true)
    expect(readFileSync(join(project, '.ocean', 'nodes', 'reg-demo.md'), 'utf-8')).toBe('# registry demo\n')
  })

  it('桌面保存含未解析/非资产链接：真实 IPC 返回结构化提示，malformed 不重复', async () => {
    const project = join(tmp, 'proj-reference-warning')
    mkdirSync(project, { recursive: true })
    expect((await call('set-project-path', project)).success).toBe(true)

    // 真实 handler → launch.cjs → saveAssetFromDesktop → saveAsset 全链路，不是 CLI stderr。
    const content = '# demo\n\n[[unknown]] [[`weird/thing`]]\n\n[[unclosed\n'
    const save = await call('save-node-file', 'warn-demo', content)
    expect(save.success).toBe(true)
    expect(save.queued).toBe(false)
    expect(save.referenceUnresolved).toEqual([
      { raw: 'unknown', reason: 'unknown-bare-name' },
      { raw: '[[unclosed', reason: 'malformed-wikilink' },
    ])
    expect(save.referenceIgnored).toEqual([{ raw: 'weird/thing', reason: 'non-asset' }])
    // malformed 只以 referenceUnresolved 出现一次；referenceWarnings 不得再带同一条。
    expect(save.referenceWarnings).toBeUndefined()
    // 保存语义不阻断：正文与提示同时落盘/返回。
    expect(readFileSync(join(project, '.ocean', 'nodes', 'warn-demo.md'), 'utf-8')).toBe(content)
  })

  it('托管态无内容变更：IPC 返回 unchanged=true（launch.cjs 不能把它吞掉）', async () => {
    // 桌面端把 unchanged 从 core 透传到弹窗/画布，中间必经 launch.cjs 的 toIpcSaveResult：
    // 这里走真实 handler + 真实 git 仓库，断言 IPC 结果里确实带 unchanged，且 queued=false。
    const project = join(tmp, 'proj-managed')
    mkdirSync(project, { recursive: true })
    expect((await call('set-project-path', project)).success).toBe(true)

    // 未托管先写一版真实线上内容（与桌面端/CLI 走同一个写入入口）
    const content = '---\nname: noop-demo\ntype: business\n---\n\n# noop demo\n'
    const first = await call('save-node-file', 'noop-demo', content)
    expect(first).toMatchObject({ success: true, queued: false })
    expect(first.unchanged).toBeUndefined()

    // 开启托管：基线提交 = 这份线上内容
    expect((await call('review-git-init')).success).toBe(true)

    // 原样再保存 = 无内容变更（剥离审核字段后与线上一致）→ 不入队
    const noop = await call('save-node-file', 'noop-demo', content)
    expect(noop).toMatchObject({ success: true, queued: false, unchanged: true })
    expect(noop.timestamp).toBeUndefined()
    // 队列里不能多出待审（没有快照目录）
    expect(existsSync(join(project, '.ocean', 'reviewQueue', 'nodes', 'noop-demo'))).toBe(false)

    // 真改了内容则照旧入队（入队行为不变的反向断言）
    const changed = await call('save-node-file', 'noop-demo', `${content}改过\n`)
    expect(changed).toMatchObject({ success: true, queued: true })
    expect(changed.unchanged).toBeUndefined()
  })

  it('引用图 IPC 读线上 .ocean，并返回 in/out/graph/impact 四个只读通道', async () => {
    const project = join(tmp, 'proj-reference')
    const ocean = join(project, '.ocean')
    mkdirSync(join(ocean, 'nodes'), { recursive: true })
    mkdirSync(join(ocean, 'resources'), { recursive: true })
    writeFileSync(join(ocean, 'resources', 'base.md'), '---\nname: base\n---\n\n# base\n', 'utf-8')
    writeFileSync(
      join(ocean, 'nodes', 'consumer.md'),
      '---\nname: consumer\nreference: [{ type: resources, name: base, relation: uses }]\n---\n\n[[`resources/base.md`|uses]]\n',
      'utf-8',
    )
    expect((await call('set-project-path', project)).success).toBe(true)

    const incoming = await call('reference-in', 'resources', 'base')
    expect(incoming.success).toBe(true)
    expect(incoming.data).toEqual([
      { kind: 'nodes', name: 'consumer', path: 'nodes/consumer.md', relation: 'uses' },
    ])

    const outgoing = await call('reference-out', 'nodes', 'consumer')
    expect(outgoing.success).toBe(true)
    expect(outgoing.data).toEqual([
      { kind: 'resources', name: 'base', path: 'resources/base.md', relation: 'uses' },
    ])

    const graph = await call('reference-graph', { center: { kind: 'nodes', name: 'consumer' }, depth: 1 })
    expect(graph.success).toBe(true)
    expect(graph.data.nodes).toHaveLength(2)
    expect(graph.data.edges).toEqual([
      { from: 'nodes/consumer', to: 'resources/base', relation: 'uses' },
    ])

    const impact = await call('reference-impact', 'resources', 'base')
    expect(impact.success).toBe(true)
    expect(impact.data.count).toBe(1)
    expect(impact.data.references[0]).toMatchObject({ kind: 'nodes', name: 'consumer', relation: 'uses' })

    // 下一次请求必须重新扫描线上 .ocean，不能复用上一次的图。
    writeFileSync(join(ocean, 'nodes', 'consumer.md'), '---\nname: consumer\n---\n\n# no refs\n', 'utf-8')
    const refreshed = await call('reference-impact', 'resources', 'base')
    expect(refreshed.success).toBe(true)
    expect(refreshed.data.count).toBe(0)
  })
})
