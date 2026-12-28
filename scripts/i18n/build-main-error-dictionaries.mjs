#!/usr/bin/env node
// 由源码生成 electron/i18n/errors/zh.json（中文原文快照），并报告 en.json 里缺失/多余的 key。
//
// 用法：
//   node scripts/i18n/build-main-error-dictionaries.mjs           # 重新生成 zh.json 并报告缺口
//   node scripts/i18n/build-main-error-dictionaries.mjs --check   # 只检查，不写文件（CI/测试用）
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { collectMainErrorStrings } from './extract-electron-error-strings.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const ZH_FILE = path.join(ROOT, 'electron', 'i18n', 'errors', 'zh.json')
const EN_FILE = path.join(ROOT, 'electron', 'i18n', 'errors', 'en.json')

/** key 只由中文原文决定：中文变了 key 就变，en 映射随之失效，强行要求重新翻译；文件挪动不影响 key。 */
export const idOf = (text) => `err.${crypto.createHash('sha1').update(text).digest('hex').slice(0, 10)}`

export function buildZhSnapshot() {
  const { entries } = collectMainErrorStrings()
  const messages = {}
  const meta = {}
  for (const entry of entries) {
    const [first] = entry.occurrences
    const id = idOf(entry.text)
    if (messages[id] && messages[id] !== entry.text) {
      throw new Error(`id 冲突：${id} 同时对应 ${JSON.stringify(messages[id])} 与 ${JSON.stringify(entry.text)}`)
    }
    messages[id] = entry.text
    meta[id] = { source: first.file, categories: entry.categories, occurrences: entry.occurrences.length }
  }
  const sorted = Object.fromEntries(Object.keys(messages).sort().map((k) => [k, messages[k]]))
  const sortedMeta = Object.fromEntries(Object.keys(sorted).map((k) => [k, meta[k]]))
  return { messages: sorted, meta: sortedMeta }
}

function readMessages(file) {
  if (!fs.existsSync(file)) return {}
  return JSON.parse(fs.readFileSync(file, 'utf8')).messages ?? {}
}

export function auditDictionaries() {
  const { messages, meta } = buildZhSnapshot()
  const en = readMessages(EN_FILE)
  const zhKeys = Object.keys(messages)
  const enKeys = Object.keys(en)
  return {
    messages,
    meta,
    zhKeys,
    enKeys,
    missing: zhKeys.filter((k) => typeof en[k] !== 'string' || en[k].trim() === ''),
    stale: enKeys.filter((k) => !(k in messages)),
  }
}

const asCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
if (asCli) {
  const check = process.argv.includes('--check')
  const { messages, meta, missing, stale } = auditDictionaries()
  const payload = {
    generatedBy: 'scripts/i18n/build-main-error-dictionaries.mjs',
    note: '中文原文快照：由源码中「会到达界面的错误文案」自动抽取。key = err.<sha1(原文)[0:10]>（只由原文决定）。请勿手改，改源码后重新生成。',
    messages,
    meta,
  }
  if (!check) {
    fs.mkdirSync(path.dirname(ZH_FILE), { recursive: true })
    fs.writeFileSync(ZH_FILE, JSON.stringify(payload, null, 2) + '\n')
  }
  console.log(`zh 快照 ${Object.keys(messages).length} 条；en 缺失 ${missing.length} 条；en 多余 ${stale.length} 条`)
  if (missing.length) console.log('缺失：\n' + missing.map((k) => `  ${k}\t${messages[k]}`).join('\n'))
  if (stale.length) console.log('多余（源码已无此文案）：\n' + stale.map((k) => `  ${k}`).join('\n'))
  if (check && (missing.length || stale.length)) process.exitCode = 1
}
