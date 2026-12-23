import { beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolveAssetDir } from '../executor'
import { currentSide } from '../agent'

let root: string

function writeRoot(value: unknown): void {
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  fs.writeFileSync(path.join(root, '.ocean', 'asset-root.json'), JSON.stringify(value), 'utf-8')
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-asset-root-'))
})

describe('资产来源解析', () => {
  it('pi / claude / codex 映射到各自的目录名与侧', () => {
    for (const [source, dirName, side] of [
      ['pi', '.pi', 'pi'],
      ['claude', '.claude', 'claude'],
      ['codex', '.codex', 'codex'],
    ] as const) {
      writeRoot({ assetRoot: source })
      expect(resolveAssetDir(root)).toBe(dirName)
      expect(currentSide(root)).toBe(side)
    }
  })

  it('缺文件或非法值回退 claude', () => {
    expect(resolveAssetDir(root)).toBe('.claude')
    expect(currentSide(root)).toBe('claude')

    writeRoot({ assetRoot: 'unknown' })
    expect(resolveAssetDir(root)).toBe('.claude')
    expect(currentSide(root)).toBe('claude')
  })
})
