#!/usr/bin/env node
/**
 * 引用/图谱/影响面 索引 vs scan 性能对拍台。
 *
 * - 三档 fixture：1k / 5k / 10k 资产（含跨类型引用、链式多跳、悬空边、知识 domain）
 * - 每个查询跑 30 次取 p50（中位数），scan 与 index 交替测量，先热身
 * - 每档单独落盘 perf/out/tier-<n>.json，并生成对比图 perf/out/ref-index-bench.svg
 *
 * 用法：node scripts/perf/ref-index-bench.cjs [--iters 30] [--tiers 1000,5000,10000]
 */
const fs = require('node:fs')
const path = require('node:path')
const { performance } = require('node:perf_hooks')

const ROOT = path.resolve(__dirname, '..', '..')
const DIST = path.join(ROOT, 'electron', 'dist', 'core')
const req = (m) => require(path.join(DIST, m))

const { buildAssetIndex, resolveAssetIndexDbPath } = req('asset-index.js')
const { scanAssets } = req('asset-scan.js')
const { buildReferenceGraph, referenceNeighbors, impact: scanImpact } = req('reference-graph.js')
const { renderReferenceFrontmatter } = req('reference.js')
const { neighbors, graph: indexGraph, impact: indexImpact } = req('asset-index-reference.js')

const args = process.argv.slice(2)
const getArg = (name, def) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def
}
const ITERS = Number(getArg('iters', '30'))
const TIERS = String(getArg('tiers', '1000,5000,10000')).split(',').map((n) => Number(n.trim()))
const OUT_DIR = path.join(ROOT, 'perf', 'out')
const FIX_ROOT = path.join(ROOT, 'perf', 'fixtures')

const ensureDir = (d) => fs.mkdirSync(d, { recursive: true })
const write = (file, content) => {
  ensureDir(path.dirname(file))
  fs.writeFileSync(file, content, 'utf-8')
}

function makeFixture(n) {
  const root = path.join(FIX_ROOT, `tier-${n}`)
  fs.rmSync(root, { recursive: true, force: true })
  const ocean = path.join(root, '.ocean')
  write(path.join(ocean, 'asset-root.json'), JSON.stringify({ assetRoot: 'claude' }))

  const fixedSkills = 20
  const fixedAgents = 5
  const fixedWorkflows = 5
  const fixedKnowledges = 20
  const nodeCount = Math.max(0, n - fixedSkills - fixedAgents - fixedWorkflows - fixedKnowledges)

  const refs = (list) => list.map((r) => ({ type: r.type, name: r.name, ...(r.relation ? { relation: r.relation } : {}) }))
  const doc = (name, list, extraMeta) =>
    renderReferenceFrontmatter(`---\nname: ${name}\n${extraMeta || ''}---\n\n# ${name}\n`, refs(list))

  // 节点链：node-i -> node-(i-1)，多跳可测；每 7 个引用一个 skill；每 11 个引用一个悬空节点。
  for (let i = 0; i < nodeCount; i += 1) {
    const list = []
    if (i > 0) list.push({ type: 'nodes', name: `node-${i - 1}` })
    if (i % 7 === 0) list.push({ type: 'skills', name: `skill-${i % fixedSkills}` })
    if (i % 11 === 0) list.push({ type: 'nodes', name: `ghost-${i}` })
    if (i % 17 === 0) list.push({ type: 'workflows', name: `wf-${i % fixedWorkflows}` })
    write(path.join(ocean, 'nodes', `node-${i}.md`), doc(`node-${i}`, list))
  }
  for (let s = 0; s < fixedSkills; s += 1) {
    write(path.join(ocean, 'skills', `skill-${s}`, 'SKILL.md'), doc(`skill-${s}`, s === 0 ? [{ type: 'nodes', name: 'node-0' }] : []))
  }
  for (let a = 0; a < fixedAgents; a += 1) {
    write(path.join(ocean, 'agents', `agent-${a}.md`), doc(`agent-${a}`, [{ type: 'nodes', name: `node-${a}` }]))
  }
  for (let w = 0; w < fixedWorkflows; w += 1) {
    write(path.join(ocean, 'workflows', `wf-${w}`, 'WORKFLOW.md'), doc(`wf-${w}`, [{ type: 'nodes', name: `node-${w}` }]))
    write(path.join(ocean, 'workflows', `wf-${w}`, 'meta-data', 'flow.json'), '{"nodes":[]}')
  }
  for (let k = 0; k < fixedKnowledges; k += 1) {
    write(
      path.join(ocean, 'knowledges', `dom-${k % 5}`, `k-${k}.md`),
      doc(`k-${k}`, k % 3 === 0 ? [{ type: 'nodes', name: `node-${k}` }] : []),
    )
  }
  return root
}

const p50 = (arr) => {
  const sorted = arr.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// 一次“旧 scan 路径”的四类操作：都包含一次全量 scanAssets + buildReferenceGraph。
const scanRun = (root, center) => {
  const graph = buildReferenceGraph(scanAssets(root))
  return {
    'reference-in': referenceNeighbors(graph, 'nodes', center, 'in').length,
    'reference-out': referenceNeighbors(graph, 'nodes', center, 'out').length,
    graph: graph.nodes.length + graph.edges.length,
    impact: scanImpact(graph, 'nodes', center, 5).length,
  }
}
const indexRun = (dbPath, center) => ({
  'reference-in': neighbors(dbPath, 'nodes', center, 'in').length,
  'reference-out': neighbors(dbPath, 'nodes', center, 'out').length,
  graph: (() => {
    const g = indexGraph(dbPath)
    return g.nodes.length + g.edges.length
  })(),
  impact: indexImpact(dbPath, 'nodes', center, 5).length,
})

const OPS = ['reference-in', 'reference-out', 'graph', 'impact']

function timeOp(fn) {
  const t = performance.now()
  fn()
  return performance.now() - t
}

function benchTier(n) {
  const root = makeFixture(n)
  const userData = path.join(OUT_DIR, `ud-tier-${n}`)
  fs.rmSync(userData, { recursive: true, force: true })
  const dbPath = resolveAssetIndexDbPath(userData, root)
  const buildStart = performance.now()
  const built = buildAssetIndex({ root, dbPath })
  const buildMs = performance.now() - buildStart

  const center = `node-${Math.max(0, Math.floor(n / 2))}`
  const target = `node-${Math.max(0, Math.floor(n / 4))}`

  // Warmup + 对拍（index 与 scan 在 fixture 上必须一致）
  const scanWarm = scanRun(root, target)
  const indexWarm = indexRun(dbPath, target)
  const parity = JSON.stringify(scanWarm) === JSON.stringify(indexWarm)

  const scans = {
    'reference-in': () => referenceNeighbors(buildReferenceGraph(scanAssets(root)), 'nodes', target, 'in'),
    'reference-out': () => referenceNeighbors(buildReferenceGraph(scanAssets(root)), 'nodes', target, 'out'),
    graph: () => buildReferenceGraph(scanAssets(root)),
    impact: () => scanImpact(buildReferenceGraph(scanAssets(root)), 'nodes', target, 5),
  }
  const idxs = {
    'reference-in': () => neighbors(dbPath, 'nodes', target, 'in'),
    'reference-out': () => neighbors(dbPath, 'nodes', target, 'out'),
    graph: () => indexGraph(dbPath),
    impact: () => indexImpact(dbPath, 'nodes', target, 5),
  }
  const samples = Object.fromEntries(OPS.map((op) => [op, { scan: [], index: [] }]))
  for (let i = 0; i < ITERS; i += 1) {
    for (const op of OPS) {
      samples[op].scan.push(timeOp(scans[op]))
      samples[op].index.push(timeOp(idxs[op]))
    }
  }

  const result = {
    tier: n,
    center,
    target,
    iters: ITERS,
    totalAssets: built.assetCount,
    totalEdges: built.edgeCount,
    buildMs: Math.round(buildMs),
    dbSizeBytes: built.dbSizeBytes,
    parity,
    p50ms: Object.fromEntries(
      OPS.map((op) => [op, { scan: round(p50(samples[op].scan)), index: round(p50(samples[op].index)) }]),
    ),
    speedup: Object.fromEntries(
      OPS.map((op) => [op, round(p50(samples[op].scan) / Math.max(0.0001, p50(samples[op].index)))]),
    ),
  }
  ensureDir(OUT_DIR)
  fs.writeFileSync(path.join(OUT_DIR, `tier-${n}.json`), JSON.stringify(result, null, 2))
  return result
}

const round = (v) => Math.round(v * 1000) / 1000

function svgChart(results) {
  const OPS = ['reference-in', 'reference-out', 'graph', 'impact']
  const colors = { 'reference-in': '#2563eb', 'reference-out': '#16a34a', graph: '#d97706', impact: '#dc2626' }
  const W = 1040
  const H = 70 + results.length * 220
  const pad = 60
  const labelBox = 300
  const bartW = W - pad * 2 - labelBox
  const lg = (v) => Math.log10(Math.max(v, 0.1))
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Helvetica,Arial">`]
  parts.push(`<text x="${pad}" y="30" font-size="20" font-weight="bold">scan (old, grey) vs index (new, color) — p50 of ${results[0].iters} runs, log scale (ms)</text>`)
  let y = 64
  for (const r of results) {
    parts.push(`<text x="${pad}" y="${y + 14}" font-size="15" font-weight="bold">tier ${r.tier}  (assets=${r.totalAssets}, edges=${r.totalEdges})</text>`)
    const maxv = Math.max(...OPS.flatMap((op) => [r.p50ms[op].scan, r.p50ms[op].index]))
    const top = lg(maxv)
    const bw = (v) => Math.max(2, ((lg(v) + 1) / (top + 1)) * bartW)
    OPS.forEach((op, i) => {
      const by = y + 26 + i * 42
      parts.push(`<text x="${pad}" y="${by + 11}" font-size="12">${op}</text>`)
      const x0 = pad + 130
      parts.push(`<rect x="${x0}" y="${by}" width="${bw(r.p50ms[op].scan)}" height="11" fill="#9ca3af"/>`)
      parts.push(`<rect x="${x0}" y="${by + 14}" width="${bw(r.p50ms[op].index)}" height="11" fill="${colors[op]}"/>`)
      parts.push(`<text x="${x0}" y="${by + 8}" font-size="10" fill="#111">scan ${r.p50ms[op].scan}ms</text>`)
      parts.push(`<text x="${x0}" y="${by + 22}" font-size="10" fill="${colors[op]}">index ${r.p50ms[op].index}ms  x${r.speedup[op]}</text>`)
    })
    y += 220
  }
  parts.push('</svg>')
  return parts.join('\n')
}

function main() {
  ensureDir(OUT_DIR)
  ensureDir(FIX_ROOT)
  const results = []
  for (const n of TIERS) {
    process.stderr.write(`bench tier ${n} ...\n`)
    const r = benchTier(n)
    results.push(r)
    process.stderr.write(`  parity=${r.parity} p50=${JSON.stringify(r.p50ms)}\n`)
  }
  fs.writeFileSync(path.join(OUT_DIR, 'ref-index-bench.svg'), svgChart(results))
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(results, null, 2))
  // Markdown 表
  const lines = ['| tier | op | scan p50 (ms) | index p50 (ms) | speedup |', '| --- | --- | ---: | ---: | ---: |']
  for (const r of results) {
    for (const op of OPS) {
      lines.push(`| ${r.tier} | ${op} | ${r.p50ms[op].scan} | ${r.p50ms[op].index} | x${r.speedup[op]} |`)
    }
  }
  fs.writeFileSync(path.join(OUT_DIR, 'table.md'), lines.join('\n') + '\n')
  process.stdout.write(lines.join('\n') + '\n')
}

main()
