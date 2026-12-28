import * as fs from 'node:fs'
import * as path from 'node:path'
import dagre from '@dagrejs/dagre'
import { assetDir, resolveAssetRef } from './paths'
import { normalizeAssetName } from './review-paths'
import { parse as parseYaml } from 'yaml'
import { generateWorkflowMd, newWorkflowId } from './workflow-md-generator'
import { readProjectLanguage } from './project-language'
import { readFrontmatterField } from './review-frontmatter'
import { type SaveAssetResult, assertSaved, saveAsset } from './asset-write'
import { validateFlow } from './workflow-validate'
import {
  type WorkflowDraft,
  clearDraftLocalNodes,
  deleteDraft,
  readDraft,
  renameDraft,
  renameDraftLocalNodes,
  requireWorkflowName,
  seedDraftLocalNodes,
  workflowDraftLocalNodesDir,
  workflowDraftPath,
  workflowHeadCommit,
  writeDraft,
} from './workflow-draft'
import { headAssetFiles, isManaged, readHeadAssetText } from './review-git'
import type { QueueFile } from './review-queue'
import type { ReferenceRelationOverrides } from './reference'

// --- path helpers ---

function workflowDir(root: string, name: string): string {
  return path.join(assetDir(root, 'workflows'), name)
}

function flowJsonPath(root: string, name: string): string {
  return path.join(workflowDir(root, name), 'meta-data', 'flow.json')
}

function workflowMdPath(root: string, name: string): string {
  return path.join(workflowDir(root, name), 'WORKFLOW.md')
}

function localNodesDir(root: string, name: string): string {
  return path.join(workflowDir(root, name), 'nodes')
}

// 草稿局部节点目录：编辑期写这里（reviewDraft 不在白名单，不进 git），save 时并入快照
function draftLocalNodesDir(root: string, name: string): string {
  return workflowDraftLocalNodesDir(root, name)
}

// 局部节点名：单个文件/路径段（与资产名一样拒绝越界）
function normalizeLocalNodeName(name: string): string {
  const n = String(name ?? '').trim().replace(/\.md$/i, '')
  if (!n || n === '.' || n === '..' || n.includes('/') || n.includes('\\')) {
    throw new Error(`非法局部节点名: ${name}（不能包含 / 或越界路径）`)
  }
  return n
}

// 目录下的 .md 文件名（去扩展名，排序）
function listNodeDirFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.toLowerCase().endsWith('.md'))
    .map((item) => item.name.replace(/\.md$/i, ''))
    .sort()
}

// --- flow.json read/write ---

// 读取展示用：读磁盘（编辑器能看到工作区里的手动改动）
function readFlowJson(root: string, name: string): any {
  const p = flowJsonPath(root, name)
  if (!fs.existsSync(p)) throw new Error(`工作流不存在: ${name}`)
  return JSON.parse(fs.readFileSync(p, 'utf-8'))
}

// 审核链路用的「线上已通过版本」：托管态以 HEAD 为准（不读工作区的手动改动），
// HEAD 没有该资产时回退磁盘（支持拷进来还没通过的新工作流）。
function readOnlineFlowJson(root: string, name: string): any {
  const headText = readHeadAssetText(root, 'workflows', name, 'meta-data/flow.json')
  if (headText !== null) return JSON.parse(headText)
  const p = flowJsonPath(root, name)
  if (!fs.existsSync(p)) throw new Error(`工作流不存在: ${name}`)
  return JSON.parse(fs.readFileSync(p, 'utf-8'))
}

// 派生草稿时回填的稳定 id：同样优先 HEAD（已通过版本），HEAD 没有时回退磁盘 / 草稿
function workflowIdForBaseline(root: string, name: string): string {
  const headMd = readHeadAssetText(root, 'workflows', name, 'WORKFLOW.md')
  if (headMd !== null) return readFrontmatterField(headMd, 'id') || name
  const mdPath = workflowMdPath(root, name)
  if (fs.existsSync(mdPath)) {
    return readFrontmatterField(fs.readFileSync(mdPath, 'utf-8'), 'id') || name
  }
  const draft = readDraft(root, name)
  const fromDraft = draft?.flow?.id
  return typeof fromDraft === 'string' && fromDraft.trim() ? fromDraft.trim() : ''
}

// 从 HEAD 树的 nodes/*.md 播种草稿（托管态以 HEAD 为唯一来源，不读工作区手动改动）：
// 草稿已有同名文件时不覆盖；只搬直接 .md 子文件与文本文件。
function seedDraftLocalNodesFromHead(root: string, name: string): number {
  const targetDir = draftLocalNodesDir(root, name)
  let seeded = 0
  for (const relPath of headAssetFiles(root, 'workflows', name)) {
    if (!relPath.startsWith('nodes/')) continue
    const fileName = relPath.slice('nodes/'.length)
    if (!fileName || fileName.includes('/')) continue
    if (fileName.startsWith('.') || !fileName.toLowerCase().endsWith('.md')) continue
    const content = readHeadAssetText(root, 'workflows', name, relPath)
    if (content === null) continue
    const target = path.join(targetDir, fileName)
    if (fs.existsSync(target)) continue
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(target, content, 'utf-8')
    seeded += 1
  }
  return seeded
}

// 不经过审核的直写：仅用于重命名这类本就要改线上目录的操作
function writeFlowJsonDirect(root: string, name: string, flow: any): void {
  const p = flowJsonPath(root, name)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, JSON.stringify(flow, null, 2), 'utf-8')
}

// --- draft model (编辑会话：草稿 → save 才提交) ---

// 草稿优先：草稿存在时读草稿，否则读线上已通过版本
function readFlowGraph(root: string, name: string): any {
  const draft = readDraft(root, name)
  if (draft) return draft.flow
  return readFlowJson(root, name)
}

function newDraft(root: string, name: string, flow: any): WorkflowDraft {
  return { name, baseCommit: workflowHeadCommit(root), flow, updatedAt: new Date().toISOString() }
}

// 编辑入口的草稿：不存在时从线上已通过版本派生（没有可派生版本时提示先 create）。
// flow.json 可能由桌面端旧版本生成（只有 nodes/edges），缺 id/name 时用 WORKFLOW.md 的 id 回填，
// 否则 generateWorkflowMd 会现场 newWorkflowId()，造成 id 漂移（P2-13）。
function ensureDraft(root: string, name: string): WorkflowDraft {
  const wfName = requireWorkflowName(name)
  const existing = readDraft(root, wfName)
  if (existing) return existing
  const hasHeadAsset = headAssetFiles(root, 'workflows', wfName).length > 0
  if (!hasHeadAsset && !fs.existsSync(flowJsonPath(root, wfName))) {
    throw new Error(`工作流不存在: ${wfName}（没有可派生的已通过版本），请先执行 ocean workflow create ${wfName}`)
  }
  const flow = readOnlineFlowJson(root, wfName)
  if (!flow || typeof flow !== 'object' || Array.isArray(flow)) {
    throw new Error(`工作流 flow.json 格式非法: ${wfName}`)
  }
  if (typeof flow.id !== 'string' || !flow.id.trim()) {
    const seeded = workflowIdForBaseline(root, wfName)
    if (seeded) flow.id = seeded
  }
  if (typeof flow.name !== 'string' || !flow.name.trim()) flow.name = wfName
  const draft = newDraft(root, wfName, flow)
  // 托管态：nodes/ 的唯一权威是草稿（saveAsset 的 replaceScopes），派生草稿时必须把线上
  // 已通过的 nodes/*.md 播种进来；否则本轮没碰过的节点会被当成「草稿里删掉了」prune 掉。
  // 托管态优先从 HEAD 播种（不读工作区手动改动）；HEAD 没有该资产（拷进来的新工作流）才回退磁盘。
  // 未托管态不播种：save 时 collectLocalNodeFiles 直接读线上 nodes/，草稿副本只会变成陈旧数据。
  if (isManaged(root)) {
    if (hasHeadAsset) seedDraftLocalNodesFromHead(root, wfName)
    else seedDraftLocalNodes(root, wfName, localNodesDir(root, wfName))
  }
  writeDraft(root, draft)
  return draft
}

// 编辑期唯一写入路径：只改草稿，不写线上、不入队
function mutateDraft<T>(root: string, name: string, mutate: (flow: any) => T): T {
  const draft = ensureDraft(root, name)
  const result = mutate(draft.flow)
  draft.updatedAt = new Date().toISOString()
  writeDraft(root, draft)
  return result
}

// --- workflow folder CRUD ---

export interface WorkflowDraftResult {
  name: string
  draftPath: string
  nodes: number
  edges: number
}

// 新建 = 建草稿（start + end + 一条默认边，与桌面端新建会话一致），不写盘、不入队
export function create(root: string, name: string, opts?: { description?: string }): WorkflowDraftResult {
  const wfName = requireWorkflowName(name)
  if (fs.existsSync(workflowDir(root, wfName))) {
    throw new Error(`工作流已存在: ${wfName}；编辑已通过版本直接 add-node/connect（会自动派生草稿），提交用 ocean workflow save ${wfName}`)
  }
  if (readDraft(root, wfName)) {
    throw new Error(`草稿已存在: ${wfName}；继续编辑，或 ocean workflow save / discard ${wfName}`)
  }
  const flow = {
    id: newWorkflowId(),
    name: wfName,
    description: opts?.description || '',
    inputs: [],
    outputs: [],
    customFields: [],
    nodes: [
      { id: 'start-1', type: 'start', position: { x: 200, y: 250 }, data: { label: '开始' } },
      { id: 'end-1', type: 'end', position: { x: 500, y: 250 }, data: { label: '结束' } },
    ],
    edges: [
      { id: 'edge-start-end', source: 'start-1', target: 'end-1', type: 'default' },
    ],
  }
  const draftPath = writeDraft(root, newDraft(root, wfName, flow))
  return { name: wfName, draftPath, nodes: flow.nodes.length, edges: flow.edges.length }
}

export function del(root: string, name: string): void {
  const wfName = requireWorkflowName(name)
  const dir = workflowDir(root, wfName)
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
  // 线上删掉后草稿不能留成孤儿（不存在时静默；含草稿里的局部节点文件）
  deleteDraft(root, wfName)
  clearDraftLocalNodes(root, wfName)
}

export function rename(root: string, oldName: string, newName: string): void {
  const from = requireWorkflowName(oldName)
  const to = requireWorkflowName(newName)
  const oldDir = workflowDir(root, from)
  const newDir = workflowDir(root, to)
  if (!fs.existsSync(oldDir)) throw new Error(`工作流不存在: ${from}`)
  if (fs.existsSync(newDir)) throw new Error(`工作流已存在: ${to}`)
  fs.renameSync(oldDir, newDir)
  // update name in flow.json（重命名本就改线上目录，这里不再入队）
  const flow = readFlowJson(root, to)
  flow.name = to
  writeFlowJsonDirect(root, to, flow)
  // 草稿跟着改名，避免留下旧名字的孤儿草稿（含草稿局部节点目录）
  renameDraft(root, from, to)
  renameDraftLocalNodes(root, from, to)
}

export function readWorkflowMd(root: string, name: string): string {
  const p = workflowMdPath(root, name)
  if (!fs.existsSync(p)) throw new Error(`WORKFLOW.md 不存在: ${name}`)
  return fs.readFileSync(p, 'utf-8')
}

// 工作流的稳定 id：线上 WORKFLOW.md 的 id（旧文件退化为工作流名）；
// 仅草稿时用草稿 flow.id（create 时就已生成，保存会原样写进 md）。
export function workflowId(root: string, name: string): string {
  const mdPath = workflowMdPath(root, name)
  if (fs.existsSync(mdPath)) {
    return readFrontmatterField(fs.readFileSync(mdPath, 'utf-8'), 'id') || name
  }
  // 仅草稿（未通过）：草稿 flow.id 在 create 时生成；草稿文件名写入时已规范化
  const normalized = normalizeAssetName(name)
  if (!normalized) return ''
  const draft = readDraft(root, normalized)
  const fromDraft = draft?.flow?.id
  return typeof fromDraft === 'string' && fromDraft.trim() ? fromDraft.trim() : ''
}

// 草稿存在时读草稿，否则读线上已通过版本
export function readFlow(root: string, name: string): string {
  return JSON.stringify(readFlowGraph(root, name), null, 2)
}

export interface WorkflowDraftStatus {
  name: string
  hasDraft: boolean
  nodes: number
  edges: number
  baseCommit: string | null
  updatedAt: string | null
  // 托管分支 HEAD 已前移（草稿派生自更早的通过版本）
  stale: boolean
  draftPath: string
}

export function draftStatus(root: string, name: string): WorkflowDraftStatus {
  const wfName = requireWorkflowName(name)
  const draft = readDraft(root, wfName)
  const head = workflowHeadCommit(root)
  if (!draft) {
    return {
      name: wfName,
      hasDraft: false,
      nodes: 0,
      edges: 0,
      baseCommit: null,
      updatedAt: null,
      stale: false,
      draftPath: workflowDraftPath(root, wfName),
    }
  }
  return {
    name: wfName,
    hasDraft: true,
    nodes: draft.flow.nodes.length,
    edges: draft.flow.edges.length,
    baseCommit: draft.baseCommit || null,
    updatedAt: draft.updatedAt || null,
    stale: !!(draft.baseCommit && head && draft.baseCommit !== head),
    draftPath: workflowDraftPath(root, wfName),
  }
}

// 丢弃草稿（不影响线上）
export function discard(root: string, name: string): string {
  const wfName = requireWorkflowName(name)
  if (!deleteDraft(root, wfName)) throw new Error(`没有草稿: ${wfName}`)
  clearDraftLocalNodes(root, wfName)
  return wfName
}

// --- graph editing ---

export function addNode(root: string, wfName: string, type: string, label: string, opts?: {
  nodeRefPath?: string
  content?: string
  condition?: string
  description?: string
}): string {
  const id = `${type}-${Date.now()}`

  let data: any
  if (type === 'business') {
    const refPath = opts?.nodeRefPath || ''
    const nodeDefName = path.basename(refPath, '.md')
    data = { label, nodeDefName, description: '', isLocal: false, nodeRefPath: refPath }
  } else if (type === 'decision') {
    const condition = opts?.condition?.trim()
    if (!condition) {
      throw new Error('decision 节点必须提供判断内容（condition 不能为空）')
    }
    data = { label, nodeDefId: 'decision', isLocal: false, condition, branches: [] }
  } else if (type === 'process') {
    data = { label, nodeDefId: 'process', content: opts?.content || '', description: opts?.description || '', isLocal: false }
  } else if (type === 'local') {
    data = { label, nodeDefId: 'local', content: opts?.content || '', description: opts?.description || '', isLocal: true, localNodeName: label }
  } else {
    throw new Error(`不支持的节点类型: ${type}`)
  }

  return mutateDraft(root, wfName, (flow) => {
    // auto position: lastX + 280
    const lastX = flow.nodes.reduce((max: number, n: any) => Math.max(max, n.position?.x || 0), 0)
    flow.nodes.push({ id, type, position: { x: lastX + 280, y: 250 }, data })
    return id
  })
}

export function connect(root: string, wfName: string, fromId: string, toId: string, branchName?: string): string {
  const edgeId = `e-${Date.now()}`
  return mutateDraft(root, wfName, (flow) => {
    const fromNode = flow.nodes.find((n: any) => n.id === fromId)
    const toNode = flow.nodes.find((n: any) => n.id === toId)
    if (!fromNode) throw new Error(`节点不存在: ${fromId}`)
    if (!toNode) throw new Error(`节点不存在: ${toId}`)

    const edge: any = { id: edgeId, source: fromId, target: toId, type: 'default' }

    if (branchName && fromNode.type === 'decision') {
      const branches = fromNode.data?.branches || []
      const branch = branches.find((b: any) => b.name === branchName)
      if (!branch) throw new Error(`分支不存在: ${branchName}`)
      edge.sourceHandle = branch.id
      edge.branchId = branch.id
      edge.branchDescription = branch.name
    }

    flow.edges.push(edge)
    return edgeId
  })
}

export function addBranch(root: string, wfName: string, nodeId: string, name: string, description?: string): string {
  const branchId = Date.now().toString()
  return mutateDraft(root, wfName, (flow) => {
    const node = flow.nodes.find((n: any) => n.id === nodeId)
    if (!node) throw new Error(`节点不存在: ${nodeId}`)
    if (node.type !== 'decision') throw new Error(`节点不是 decision 类型: ${nodeId}`)

    if (!node.data.branches) node.data.branches = []
    const newBranch = { id: branchId, name, description: description || '' }

    if (node.data.branches.length === 0) {
      // first branch: auto-append "其他" sibling (与 GUI PropertiesPanel.tsx:75-84 一致)
      node.data.branches.push(newBranch)
      node.data.branches.push({
        id: `${branchId}-other`,
        name: '其他',
        description: '均不符合上述分类的进入本分支',
      })
    } else {
      // insert before "其他" (与 GUI PropertiesPanel.tsx:103-117 一致)
      const otherIdx = node.data.branches.findIndex((b: any) => b.name === '其他')
      if (otherIdx >= 0) {
        node.data.branches.splice(otherIdx, 0, newBranch)
      } else {
        node.data.branches.push(newBranch)
      }
    }

    return branchId
  })
}

export function removeNode(root: string, wfName: string, nodeId: string): void {
  mutateDraft(root, wfName, (flow) => {
    flow.nodes = flow.nodes.filter((n: any) => n.id !== nodeId)
    // delete associated edges (与 GUI flowEditorStore.ts:124-128 一致)
    flow.edges = flow.edges.filter((e: any) => e.source !== nodeId && e.target !== nodeId)
  })
}

export function disconnect(root: string, wfName: string, fromId: string, toId: string, branchName?: string): void {
  mutateDraft(root, wfName, (flow) => {
    flow.edges = flow.edges.filter((e: any) => {
      if (e.source !== fromId || e.target !== toId) return true
      if (branchName) {
        // match by branch name via sourceHandle -> branch lookup
        const fromNode = flow.nodes.find((n: any) => n.id === fromId)
        if (fromNode?.type === 'decision' && fromNode.data?.branches) {
          const branch = fromNode.data.branches.find((b: any) => b.name === branchName)
          if (!branch) return true // branch not found, keep edge
          return e.sourceHandle !== branch.id
        }
      }
      return false // delete matching edge
    })
  })
}

// --- list operations ---

export function listNodes(root: string, wfName: string): string {
  const flow = readFlowGraph(root, wfName)
  const rows = flow.nodes.map((n: any) => {
    const refPath = n.data?.nodeRefPath || n.data?.content || ''
    return `| ${n.id} | ${n.type} | ${n.data?.label || ''} | ${refPath} |`
  })
  return ['| ID | type | label | ref-path |', '|------|------|-------|----------|', ...rows].join('\n')
}

export function listEdges(root: string, wfName: string): string {
  const flow = readFlowGraph(root, wfName)
  const rows = flow.edges.map((e: any) => {
    const branch = e.branchId || ''
    return `| ${e.source} | ${e.target} | ${branch} |`
  })
  return ['| source | target | branch |', '|--------|--------|--------|', ...rows].join('\n')
}

// --- generate（只作用于草稿）---

// dagre auto-layout (dagre bundled by esbuild, see build:electron)
function applyAutoLayout(flow: any): void {
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'LR', ranksep: 260, nodesep: 120, ranker: 'tight-tree' })
  g.setDefaultEdgeLabel(() => ({}))
  const NW = 180, NH = 60
  ;(flow.nodes || []).forEach((n: any) => {
    g.setNode(n.id, { width: NW, height: n.type === 'decision' ? 100 : NH })
  })
  ;(flow.edges || []).forEach((e: any) => { g.setEdge(e.source, e.target) })
  dagre.layout(g)
  flow.nodes = (flow.nodes || []).map((node: any) => {
    const d = g.node(node.id)
    return { ...node, position: {
      x: (d?.x || 0) - NW / 2,
      y: (d?.y || 0) - (node.type === 'decision' ? 100 : NH) / 2,
    }}
  })
}

// 清洗 flow：business 节点重算 nodeRefPath（与 GUI storage.ts:1051-1056 一致），补齐 name
function normalizeFlowForWrite(flow: any, wfName: string): any {
  const next = { ...flow }
  if (!next.name) next.name = wfName
  next.nodes = (Array.isArray(flow.nodes) ? flow.nodes : []).map((node: any) => {
    if (node?.type === 'business' && node.data?.nodeDefName) {
      return { ...node, data: { ...node.data, nodeRefPath: `nodes/${node.data.nodeDefName}.md` } }
    }
    return node
  })
  next.edges = Array.isArray(flow.edges) ? flow.edges : []
  return next
}

// 局部节点也走审核（owner 明确要求，P1-B）：一次保存 = 一条快照，含 WORKFLOW.md +
// meta-data/flow.json + nodes/*.md。内容来源优先级：
//   ① 未托管：线上 nodes/*.md（此时 local-node create/update 直接落盘）；
//   ② 草稿 nodes/*.md（托管下 create/update 只写草稿）；
//   ③ 图里声明的局部节点：草稿文件没有时用 data.content，再退到线上文件（兼容历史数据）
// → 图里没有、草稿也没有的节点文件不会进快照，通过时随 prune 一起从线上删除（= 用户删掉的节点）。
function collectLocalNodeFiles(root: string, wfName: string, flow: any): QueueFile[] {
  const contents = new Map<string, string>()
  const readDirInto = (dir: string): void => {
    for (const name of listNodeDirFiles(dir)) {
      contents.set(name, fs.readFileSync(path.join(dir, `${name}.md`), 'utf-8'))
    }
  }
  if (!isManaged(root)) readDirInto(localNodesDir(root, wfName))
  readDirInto(draftLocalNodesDir(root, wfName))
  for (const node of flow.nodes || []) {
    if (node?.type !== 'local') continue
    const raw = node.data?.localNodeName || node.data?.label
    if (!raw) continue
    const name = String(raw).trim().replace(/\.md$/i, '')
    if (!name || contents.has(name)) continue
    const embedded = typeof node.data?.content === 'string' ? node.data.content : ''
    if (embedded.trim()) {
      contents.set(name, embedded)
      continue
    }
    // 图里声明了但没有内联内容：沿用线上已有文件（历史版本写入的节点），不凭空清空。
    // 托管态有 HEAD 版本时只读 HEAD（不读工作区手动改动）；HEAD 没有该资产才回退磁盘。
    if (isManaged(root) && headAssetFiles(root, 'workflows', wfName).length > 0) {
      const headText = readHeadAssetText(root, 'workflows', wfName, `nodes/${name}.md`)
      contents.set(name, headText ?? '')
    } else {
      const live = path.join(localNodesDir(root, wfName), `${name}.md`)
      contents.set(name, fs.existsSync(live) ? fs.readFileSync(live, 'utf-8') : '')
    }
  }
  return [...contents.entries()].map(([name, content]) => ({ relPath: `nodes/${name}.md`, content }))
}

// 仅草稿/线上图（不创建草稿）：用于删除前的存在性检查
function readFlowForInspection(root: string, wfName: string): any | null {
  const draft = readDraft(root, wfName)
  if (draft) return draft.flow
  if (isManaged(root) && headAssetFiles(root, 'workflows', wfName).length > 0) {
    return readOnlineFlowJson(root, wfName)
  }
  if (fs.existsSync(flowJsonPath(root, wfName))) return readFlowJson(root, wfName)
  return null
}

function localNodeIdsInFlow(flow: any, name: string): Set<string> {
  const ids = new Set<string>()
  for (const node of flow?.nodes || []) {
    if (node?.type !== 'local') continue
    const nodeName = String(node.data?.localNodeName || node.data?.label || '').replace(/\.md$/i, '')
    if (nodeName === name && typeof node.id === 'string') ids.add(node.id)
  }
  return ids
}

// 从草稿图里摘掉局部节点（连同相连的边）：否则 save 会按 data.content 把它重建出来
function removeLocalNodeFromFlow(root: string, wfName: string, name: string): boolean {
  const flow = readFlowForInspection(root, wfName)
  if (!flow) return false
  const ids = localNodeIdsInFlow(flow, name)
  if (ids.size === 0) return false
  mutateDraft(root, wfName, (draftFlow: any) => {
    draftFlow.nodes = (draftFlow.nodes || []).filter((n: any) => !ids.has(n?.id))
    draftFlow.edges = (draftFlow.edges || []).filter((e: any) => !ids.has(e.source) && !ids.has(e.target))
  })
  return true
}

// 布局只改草稿：不再写盘、不入队
export function generate(root: string, wfName: string): WorkflowDraftResult {
  const wf = requireWorkflowName(wfName)
  return mutateDraft(root, wf, (flow) => {
    applyAutoLayout(flow)
    return {
      name: wf,
      draftPath: workflowDraftPath(root, wf),
      nodes: (flow.nodes || []).length,
      edges: (flow.edges || []).length,
    }
  })
}

// --- save / import：唯一提交入口（一次 saveAsset = 恰好一条待审）---

function commitFlow(root: string, wfName: string, flow: any, relationOverrides?: ReferenceRelationOverrides): SaveAssetResult {
  const normalized = normalizeFlowForWrite(flow, wfName)
  // 局部节点不再直写线上（P1-B）：与主文件进同一条快照，通过时才落盘。
  // replaceScopes: ['nodes'] 表示 nodes/ 下「线上有、快照里没有」的文件就是已删除的局部节点
  const md = generateWorkflowMd(normalized, normalized.nodes, normalized.edges, readProjectLanguage(root))
  return assertSaved(saveAsset(root, {
    kind: 'workflows',
    name: wfName,
    files: [
      { relPath: 'WORKFLOW.md', content: md },
      { relPath: 'meta-data/flow.json', content: JSON.stringify(normalized, null, 2) },
      ...collectLocalNodeFiles(root, wfName, normalized),
    ],
    replaceScopes: ['nodes'],
    relationOverrides,
  }))
}

/**
 * 只读预览：按 save 相同口径生成 WORKFLOW.md 与 meta-data/flow.json 文本。
 * 供 CLI `--reference` 在保存前校验；不写盘、不修改草稿。
 * 没有草稿时返回 null（真正的 save 会给出与草稿相关的错误）。
 */
export function referencePreview(root: string, name: string): { content: string; flowJson: string } | null {
  const wfName = requireWorkflowName(name)
  const draft = readDraft(root, wfName)
  if (!draft) return null
  const normalized = normalizeFlowForWrite(draft.flow, wfName)
  return {
    content: generateWorkflowMd(normalized, normalized.nodes, normalized.edges, readProjectLanguage(root)),
    flowJson: JSON.stringify(normalized),
  }
}

// 草稿 → 校验 → WORKFLOW.md + meta-data/flow.json → 一次提交 → 删除草稿
export function save(root: string, name: string, opts?: { relationOverrides?: ReferenceRelationOverrides }): SaveAssetResult {
  const wfName = requireWorkflowName(name)
  const draft = readDraft(root, wfName)
  if (!draft) {
    throw new Error(`没有草稿: ${wfName}；编辑命令会产生草稿，自动化可直接用 ocean workflow import ${wfName} --graph-file <path>`)
  }

  const invalid = validateFlow(draft.flow)
  if (invalid) {
    // 校验失败保留草稿，已通过的线上版本不受影响
    throw new Error(`工作流校验未通过: ${invalid}\n草稿已保留: ${workflowDraftPath(root, wfName)}`)
  }

  const res = commitFlow(root, wfName, draft.flow, opts?.relationOverrides)
  deleteDraft(root, wfName)
  // 草稿局部节点已进快照（托管）或已写入（未托管），草稿副本不再需要
  clearDraftLocalNodes(root, wfName)
  return res
}

// 自动化一次性入口：整张图 → 校验 → md + json → 一次提交，不产生草稿
export function importWorkflow(
  root: string,
  name: string,
  graphFile: string,
  opts?: { description?: string },
): SaveAssetResult {
  const wfName = requireWorkflowName(name)
  const file = String(graphFile || '')
  if (!file) throw new Error('import 需要 --graph-file <path>')
  // 有未提交草稿时直接导入会把两边的版本分叉，先让用户决定 save 还是 discard
  if (readDraft(root, wfName)) {
    throw new Error(`存在未提交的草稿: ${wfName}；请先 ocean workflow save ${wfName} 或 ocean workflow discard ${wfName}`)
  }
  if (!fs.existsSync(file)) throw new Error(`--graph-file 文件不存在: ${file}`)

  let text: string
  try {
    text = fs.readFileSync(file, 'utf-8')
  } catch (e: any) {
    throw new Error(`读取 --graph-file 失败: ${file}（${e?.message ?? String(e)}）`)
  }
  let raw: any
  try {
    raw = JSON.parse(text)
  } catch (e: any) {
    throw new Error(`--graph-file 不是合法 JSON: ${file}（${e?.message ?? String(e)}）`)
  }

  // 支持裸图 { nodes, edges } 与草稿/flow 包装 { flow: { nodes, edges } }
  const graph = raw && Array.isArray(raw.flow?.nodes) ? raw.flow : raw
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new Error('--graph-file 必须是 { nodes, edges } 形式的图，或 { flow: { nodes, edges } } 的草稿文件')
  }

  const flow = {
    ...graph,
    name: wfName,
    description: opts?.description ?? (typeof graph.description === 'string' ? graph.description : ''),
  }
  const invalid = validateFlow(flow)
  if (invalid) throw new Error(`工作流校验未通过: ${invalid}`)

  return commitFlow(root, wfName, flow)
}

// --- 旧单文件工作流（.ocean/workflows/<name>.md）迁移 ---

// 旧版（单文件）工作流：工作流目录下直接放一个 <name>.md
export function legacyWorkflowNames(root: string): string[] {
  const dir = assetDir(root, 'workflows')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.toLowerCase().endsWith('.md'))
    .map((item) => item.name.replace(/\.md$/i, ''))
    .sort()
}

export interface LegacyWorkflowMigration {
  migrated: Array<{ name: string; flowJsonPath: string }>
  failed: Array<{ name: string; reason: string }>
}

// 旧文件的 flowData 是 frontmatter 里的一段 JSON 字符串；解析失败就报错，不猜图
function readLegacyFlow(raw: string): { meta: Record<string, any>; graph: { nodes: any[]; edges: any[] } } | { error: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)
  if (!match) return { error: '没有 frontmatter（不是旧版工作流文件）' }
  let meta: any
  try {
    meta = parseYaml(match[1]) ?? {}
  } catch (e: any) {
    return { error: `frontmatter 无法解析: ${e?.message ?? String(e)}` }
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { error: 'frontmatter 不是映射结构' }
  const rawFlow = meta.flowData
  if (rawFlow === undefined || rawFlow === null || rawFlow === '') {
    return { error: '缺少 flowData（无法还原流程图）' }
  }
  let graph: any
  try {
    graph = typeof rawFlow === 'string' ? JSON.parse(rawFlow) : rawFlow
  } catch (e: any) {
    return { error: `flowData 不是合法 JSON: ${e?.message ?? String(e)}` }
  }
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return { error: 'flowData 缺少 nodes/edges 数组' }
  }
  return { meta, graph: { nodes: graph.nodes, edges: graph.edges } }
}

/**
 * 旧单文件工作流 → 文件夹结构：<name>.md → <name>/WORKFLOW.md + <name>/meta-data/flow.json。
 * flow.json 用旧文件 frontmatter 里的 flowData 还原（并补 id/name，避免 CLI 派发草稿时 id 漂移）。
 * 目标目录已存在时跳过该条（不覆盖已有文件夹）；任何一条失败都不影响其它条。
 * 注意：这是结构性写盘，托管开启时调用方必须先守门（CLI 已守）。
 */
export function migrateLegacyWorkflows(root: string): LegacyWorkflowMigration {
  const dir = assetDir(root, 'workflows')
  const result: LegacyWorkflowMigration = { migrated: [], failed: [] }
  for (const name of legacyWorkflowNames(root)) {
    const legacyPath = path.join(dir, `${name}.md`)
    const targetDir = path.join(dir, name)
    if (fs.existsSync(targetDir)) {
      result.failed.push({ name, reason: `目标文件夹已存在: .ocean/workflows/${name}/` })
      continue
    }
    let raw: string
    try {
      raw = fs.readFileSync(legacyPath, 'utf-8')
    } catch (e: any) {
      result.failed.push({ name, reason: `读取失败: ${e?.message ?? String(e)}` })
      continue
    }
    const parsed = readLegacyFlow(raw)
    if ('error' in parsed) {
      result.failed.push({ name, reason: parsed.error })
      continue
    }
    const flow = {
      id: typeof parsed.meta.id === 'string' && parsed.meta.id.trim() ? parsed.meta.id.trim() : name,
      name: typeof parsed.meta.name === 'string' && parsed.meta.name.trim() ? parsed.meta.name.trim() : name,
      description: typeof parsed.meta.description === 'string' ? parsed.meta.description : '',
      inputs: Array.isArray(parsed.meta.inputs) ? parsed.meta.inputs : [],
      outputs: Array.isArray(parsed.meta.outputs) ? parsed.meta.outputs : [],
      customFields: Array.isArray(parsed.meta.customFields) ? parsed.meta.customFields : [],
      nodes: parsed.graph.nodes,
      edges: parsed.graph.edges,
    }
    const flowJsonPath = path.join(targetDir, 'meta-data', 'flow.json')
    try {
      fs.mkdirSync(path.dirname(flowJsonPath), { recursive: true })
      // 先写新结构，成功后再删旧文件：中断时最多留两份，不会丢内容
      fs.writeFileSync(path.join(targetDir, 'WORKFLOW.md'), raw, 'utf-8')
      fs.writeFileSync(flowJsonPath, JSON.stringify(flow, null, 2) + '\n', 'utf-8')
      fs.unlinkSync(legacyPath)
      result.migrated.push({ name, flowJsonPath })
    } catch (e: any) {
      result.failed.push({ name, reason: `写入失败: ${e?.message ?? String(e)}` })
    }
  }
  return result
}

// --- doctor (11 checks, ported from GUI validateWorkflow + CLI extensions) ---

interface CheckResult {
  check: string
  passed: boolean
  message: string
}

export function doctor(root: string, wfName: string, json: boolean = false): string {
  // 草稿存在时检查草稿（与 save 校验同一份图）
  const flow = readFlowGraph(root, wfName)
  const nodes: any[] = flow.nodes || []
  const edges: any[] = flow.edges || []
  const results: CheckResult[] = []

  // 1. 非空检查
  results.push({
    check: '非空检查',
    passed: nodes.length > 0,
    message: nodes.length > 0 ? `通过 — ${nodes.length} 个节点` : '失败 — 工作流为空',
  })

  // 2. 起始节点
  const startNodes = nodes.filter(n => n.type === 'start')
  results.push({
    check: '起始节点',
    passed: startNodes.length > 0,
    message: startNodes.length > 0 ? `通过 — ${startNodes.map(n => n.id).join(', ')}` : '失败 — 缺少起始节点',
  })

  // 3. 结束节点
  const endNodes = nodes.filter(n => n.type === 'end')
  results.push({
    check: '结束节点',
    passed: endNodes.length > 0,
    message: endNodes.length > 0 ? `通过 — ${endNodes.map(n => n.id).join(', ')}` : '失败 — 缺少结束节点',
  })

  // 4. 起始节点出边
  const startHasOut = startNodes.some(s => edges.some(e => e.source === s.id))
  results.push({
    check: '起始节点出边',
    passed: startHasOut,
    message: startHasOut ? `通过 — ${edges.filter(e => startNodes.some(s => s.id === e.source)).length} 条出边` : '失败 — 起始节点没有出边',
  })

  // 5. 结束节点入边
  const endHasIn = endNodes.some(e => edges.some(ed => ed.target === e.id))
  results.push({
    check: '结束节点入边',
    passed: endHasIn,
    message: endHasIn ? `通过 — ${edges.filter(e => endNodes.some(en => en.id === e.target)).length} 条入边` : '失败 — 结束节点没有入边',
  })

  // 6. 孤立节点
  const orphans = nodes.filter(n => {
    if (n.type === 'start' || n.type === 'end') return false
    const hasOut = edges.some(e => e.source === n.id)
    const hasIn = edges.some(e => e.target === n.id)
    return !hasOut && !hasIn
  })
  results.push({
    check: '孤立节点',
    passed: orphans.length === 0,
    message: orphans.length === 0 ? '通过 — 无孤立节点' : `失败 — 孤立节点: ${orphans.map(n => n.id).join(', ')}`,
  })

  // 7. 分支节点连线
  const decisionNodes = nodes.filter(n => n.type === 'decision' && n.data?.branches?.length > 0)
  let branchIssues: string[] = []
  for (const node of decisionNodes) {
    for (const branch of node.data.branches) {
      if (!edges.some(e => e.source === node.id && e.sourceHandle === branch.id)) {
        branchIssues.push(`${node.id}/${branch.name}`)
      }
    }
  }
  results.push({
    check: '分支节点连线',
    passed: branchIssues.length === 0,
    message: branchIssues.length === 0
      ? `通过 — ${decisionNodes.length} 个 decision，分支全部已连接`
      : `失败 — 未连接分支: ${branchIssues.join(', ')}`,
  })

  // 8. 可达性 (BFS from start)
  const adjacency = new Map<string, string[]>()
  for (const node of nodes) adjacency.set(node.id, [])
  for (const edge of edges) {
    if (adjacency.has(edge.source)) adjacency.get(edge.source)!.push(edge.target)
  }
  const visited = new Set<string>()
  const queue = [...startNodes.map(n => n.id)]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    for (const neighbor of adjacency.get(current) || []) {
      if (!visited.has(neighbor)) queue.push(neighbor)
    }
  }
  const unreachable = nodes.filter(n => n.type !== 'start' && !visited.has(n.id))
  results.push({
    check: '可达性',
    passed: unreachable.length === 0,
    message: unreachable.length === 0
      ? '通过 — 所有节点可从 start 到达'
      : `失败 — 不可达节点: ${unreachable.map(n => n.id).join(', ')}`,
  })

  // 9. 边引用完整性 (CLI extension)
  const nodeIds = new Set(nodes.map(n => n.id))
  const danglingEdges = edges.filter(e => !nodeIds.has(e.source) || !nodeIds.has(e.target))
  results.push({
    check: '边引用完整性',
    passed: danglingEdges.length === 0,
    message: danglingEdges.length === 0
      ? `通过 — ${edges.length} 条边，引用全部有效`
      : `失败 — ${danglingEdges.length} 条边引用无效节点`,
  })

  // 10. 节点文件引用 (CLI extension)
  const businessNodes = nodes.filter(n => n.type === 'business' && n.data?.nodeRefPath)
  const missingFiles: string[] = []
  for (const node of businessNodes) {
    const refPath = node.data.nodeRefPath
    const fullPath = resolveAssetRef(root, refPath)
    if (!fs.existsSync(fullPath)) missingFiles.push(`${node.id} -> ${refPath}`)
  }
  results.push({
    check: '节点文件引用',
    passed: missingFiles.length === 0,
    message: missingFiles.length === 0
      ? `通过 — ${businessNodes.length} 个 business，文件全部存在`
      : `失败 — 文件不存在: ${missingFiles.join(', ')}`,
  })

  // 11. decision 判断内容完整性 (CLI extension)
  const decisionNodesForCheck = nodes.filter(n => n.type === 'decision')
  const emptyConditions: string[] = []
  for (const node of decisionNodesForCheck) {
    const cond = node.data?.condition
    if (!cond || !cond.trim() || cond.trim() === 'N/A') {
      emptyConditions.push(node.id)
    }
  }
  results.push({
    check: 'decision 判断内容完整性',
    passed: emptyConditions.length === 0,
    message: emptyConditions.length === 0
      ? `通过 — ${decisionNodesForCheck.length} 个 decision，判断内容完整`
      : `失败 — 判断内容为空: ${emptyConditions.join(', ')}`,
  })

  // 12. 旧单文件工作流（p2-24）：目录级提示，不影响当前工作流的图检查
  const legacy = legacyWorkflowNames(root)
  results.push({
    check: '旧单文件工作流',
    passed: legacy.length === 0,
    message: legacy.length === 0
      ? '通过 — 无 .ocean/workflows/*.md'
      : `提示 — 检测到旧单文件工作流: ${legacy.join(', ')}（运行 ocean workflow migrate-legacy 迁移）`,
  })

  if (json) {
    return JSON.stringify(results, null, 2)
  }

  const rows = results.map(r => `| ${r.check} | ${r.passed ? '通过' : '失败'} | ${r.message} |`)
  return ['| 检查项 | 结果 | 说明 |', '|------|------|------|', ...rows].join('\n')
}

// --- local node CRUD ---

export function listLocalNodes(root: string, wfName: string): string[] {
  const wf = requireWorkflowName(wfName)
  // 草稿优先展示：草稿里的节点（含未通过审核的新节点）与线上节点取并集
  const names = new Set([...listNodeDirFiles(draftLocalNodesDir(root, wf)), ...listNodeDirFiles(localNodesDir(root, wf))])
  return [...names].sort()
}

export function readLocalNode(root: string, wfName: string, nodeName: string): string {
  const wf = requireWorkflowName(wfName)
  const name = normalizeLocalNodeName(nodeName)
  // 草稿优先：审核通过前编辑器看到的是草稿内容
  for (const dir of [draftLocalNodesDir(root, wf), localNodesDir(root, wf)]) {
    const p = path.join(dir, `${name}.md`)
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf-8')
  }
  throw new Error(`局部节点不存在: ${name}`)
}

// 新建：托管时只写草稿（随 workflow save 一次入队，不直写线上）；未托管时仍直接落盘
export function createLocalNode(root: string, wfName: string, nodeName: string, content: string): void {
  const wf = requireWorkflowName(wfName)
  const name = normalizeLocalNodeName(nodeName)
  const draftPath = path.join(draftLocalNodesDir(root, wf), `${name}.md`)
  const livePath = path.join(localNodesDir(root, wf), `${name}.md`)
  if (fs.existsSync(livePath) || fs.existsSync(draftPath)) throw new Error(`局部节点已存在: ${name}`)
  if (isManaged(root)) {
    // 草稿图必须存在，否则 workflow save 无草稿可提交
    ensureDraft(root, wf)
    fs.mkdirSync(path.dirname(draftPath), { recursive: true })
    fs.writeFileSync(draftPath, content, 'utf-8')
    return
  }
  fs.mkdirSync(path.dirname(livePath), { recursive: true })
  fs.writeFileSync(livePath, content, 'utf-8')
}

// 更新：与新建同一套落点（托管 → 草稿，未托管 → 线上）
export function updateLocalNode(root: string, wfName: string, nodeName: string, content: string): void {
  const wf = requireWorkflowName(wfName)
  const name = normalizeLocalNodeName(nodeName)
  const draftPath = path.join(draftLocalNodesDir(root, wf), `${name}.md`)
  const livePath = path.join(localNodesDir(root, wf), `${name}.md`)
  // 不存在判断：HEAD ∪ 磁盘 ∪ 草稿 任一存在即可继续
  const headHasNode = isManaged(root) && headAssetFiles(root, 'workflows', wf).includes(`nodes/${name}.md`)
  if (!fs.existsSync(livePath) && !fs.existsSync(draftPath) && !headHasNode) {
    throw new Error(`局部节点不存在: ${name}`)
  }
  if (isManaged(root)) {
    ensureDraft(root, wf)
    fs.mkdirSync(path.dirname(draftPath), { recursive: true })
    fs.writeFileSync(draftPath, content, 'utf-8')
    return
  }
  fs.mkdirSync(path.dirname(livePath), { recursive: true })
  fs.writeFileSync(livePath, content, 'utf-8')
}

// 删除：托管时只动草稿（草稿文件 + 草稿图里的同名节点）——快照里没有它，通过时 prune 就会删掉；
// 未托管保持旧行为（立即删线上文件）。
export function delLocalNode(root: string, wfName: string, nodeName: string): void {
  const wf = requireWorkflowName(wfName)
  const name = normalizeLocalNodeName(nodeName)
  const draftPath = path.join(draftLocalNodesDir(root, wf), `${name}.md`)
  const livePath = path.join(localNodesDir(root, wf), `${name}.md`)
  const hadDraftFile = fs.existsSync(draftPath)
  const hadLiveFile = fs.existsSync(livePath)
  const headHasNode = isManaged(root) && headAssetFiles(root, 'workflows', wf).includes(`nodes/${name}.md`)
  const flow = readFlowForInspection(root, wf)
  const inFlow = !!flow && localNodeIdsInFlow(flow, name).size > 0
  if (!hadDraftFile && !hadLiveFile && !inFlow && !headHasNode) {
    throw new Error(`局部节点不存在: ${name}`)
  }
  const managed = isManaged(root)
  // 托管：删除必须能随 workflow save 生效，所以草稿图先就位（derive 自线上已通过版本）
  if (managed) ensureDraft(root, wf)
  // 顺序很关键：ensureDraft 会把线上 nodes/ 播种进草稿（草稿优先），所以这里总按
  // 「删掉草稿里的这一份」处理——否则刚播种出来的节点文件会跟着进快照，删除就失效了。
  fs.rmSync(draftPath, { force: true })
  if (inFlow) removeLocalNodeFromFlow(root, wf, name)
  // 未托管：保持「立即生效」，直接删线上文件；
  // 托管：不动线上（快照里少掉这个文件 → 通过时 pruneLiveToSnapshot 删除并提交 D）
  if (!managed && hadLiveFile) fs.unlinkSync(livePath)
}

// --- auto layout (ported from GUI flowEditorStore.ts:431-625) ---

