import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  assetIndexConfigPath,
  defaultAssetIndexConfig,
  generalSettingsPath,
  isAssetIndexAutoSyncDue,
  parseAssetIndexConfig,
  readAssetIndexConfig,
  updateAssetIndexConfig,
} from '../asset-index-config'

const dirs: string[] = []
const makeProject = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-index-config-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const writeJson = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf-8')
}

describe('asset index config contract', () => {
  it('missing file yields six-field defaults without creating a file', () => {
    const root = makeProject()
    expect(readAssetIndexConfig(root)).toEqual(defaultAssetIndexConfig())
    expect(fs.existsSync(assetIndexConfigPath(root))).toBe(false)
  })

  it('migrates general.json assetIndex.enabled once and removes only the legacy switch', () => {
    const root = makeProject()
    writeJson(generalSettingsPath(root), {
      language: 'en-US',
      assetIndex: { enabled: true, note: 'keep' },
      future: { kept: true },
    })

    expect(readAssetIndexConfig(root)).toEqual({
      enabled: true,
      autoSync: { enabled: false, intervalMinutes: 15 },
      lastSync: { branch: null, commit: null, syncedAt: null, mode: null },
    })
    expect(JSON.parse(fs.readFileSync(assetIndexConfigPath(root), 'utf-8'))).toMatchObject({
      enabled: true,
      autoSync: { enabled: false, intervalMinutes: 15 },
      lastSync: { branch: null, commit: null, syncedAt: null, mode: null },
    })
    const general = JSON.parse(fs.readFileSync(generalSettingsPath(root), 'utf-8'))
    expect(general).toEqual({
      language: 'en-US',
      assetIndex: { note: 'keep' },
      future: { kept: true },
    })

    // 再改 legacy 不会覆盖已建立的唯一事实源
    general.assetIndex.enabled = false
    writeJson(generalSettingsPath(root), general)
    expect(readAssetIndexConfig(root).enabled).toBe(true)
  })

  it('read-merge-write preserves unknown top-level and nested fields', () => {
    const root = makeProject()
    writeJson(assetIndexConfigPath(root), {
      enabled: false,
      futureTop: { keep: 1 },
      autoSync: { enabled: false, intervalMinutes: 15, futureAuto: 'keep' },
      lastSync: { branch: null, commit: null, syncedAt: null, mode: null, futureLast: 'keep' },
    })

    updateAssetIndexConfig(root, {
      enabled: true,
      autoSync: { enabled: true, intervalMinutes: 5 },
      lastSync: {
        branch: 'main',
        commit: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
        syncedAt: '2026-12-29T01:02:03.000Z',
        mode: 'remote-ref',
      },
    })

    const written = JSON.parse(fs.readFileSync(assetIndexConfigPath(root), 'utf-8'))
    expect(written).toMatchObject({
      enabled: true,
      futureTop: { keep: 1 },
      autoSync: { enabled: true, intervalMinutes: 5, futureAuto: 'keep' },
      lastSync: {
        branch: 'main',
        commit: 'abcdef0123456789abcdef0123456789abcdef01',
        syncedAt: '2026-12-29T01:02:03.000Z',
        mode: 'remote-ref',
        futureLast: 'keep',
      },
    })
    expect(fs.readdirSync(path.dirname(assetIndexConfigPath(root))).filter((name) => name.includes('.tmp-'))).toEqual([])
    expect(parseAssetIndexConfig(written).autoSync.intervalMinutes).toBe(5)
  })

  it('malformed known fields fall back and interval stays in contract range', () => {
    expect(parseAssetIndexConfig({ enabled: 'true', autoSync: { intervalMinutes: 0 } })).toEqual(defaultAssetIndexConfig())
    expect(parseAssetIndexConfig({ autoSync: { intervalMinutes: 60 } }).autoSync.intervalMinutes).toBe(60)
  })
})

describe('auto sync due semantics', () => {
  it('requires both index and auto sync enabled', () => {
    const base = {
      ...defaultAssetIndexConfig(),
      lastSync: { branch: null, commit: null, syncedAt: '2026-12-29T00:00:00.000Z', mode: null },
    }
    const now = new Date('2026-12-29T00:20:00.000Z')
    expect(isAssetIndexAutoSyncDue(base, now)).toBe(false)
    expect(isAssetIndexAutoSyncDue({ ...base, enabled: true }, now)).toBe(false)
    expect(isAssetIndexAutoSyncDue({ ...base, autoSync: { enabled: true, intervalMinutes: 15 } }, now)).toBe(false)
    expect(isAssetIndexAutoSyncDue({
      ...base,
      enabled: true,
      autoSync: { enabled: true, intervalMinutes: 15 },
    }, now)).toBe(true)
    expect(isAssetIndexAutoSyncDue({
      ...base,
      enabled: true,
      autoSync: { enabled: true, intervalMinutes: 30 },
    }, now)).toBe(false)
  })

  it('missing or invalid last sync is due when enabled', () => {
    const config = {
      enabled: true,
      autoSync: { enabled: true, intervalMinutes: 15 },
      lastSync: { branch: null, commit: null, syncedAt: null, mode: null },
    }
    expect(isAssetIndexAutoSyncDue(config)).toBe(true)
    expect(isAssetIndexAutoSyncDue({ ...config, lastSync: { ...config.lastSync, syncedAt: 'bad' } })).toBe(true)
  })
})
