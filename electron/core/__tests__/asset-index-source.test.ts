import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  buildAssetIndexFromSource,
  readAssetIndexWorktreeState,
} from '../asset-index-source'
import {
  ASSET_INDEX_SCHEMA_VERSION,
  readAssetIndexFileState,
  resolveAssetIndexDbPath,
} from '../asset-index'

const { DatabaseSync } = createRequire(`${process.cwd()}/package.json`)('node:sqlite') as {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): { get(...params: any[]): any; all(...params: any[]): any[] }
    close(): void
  }
}

const dirs: string[] = []

const tmpDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf-8')
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

interface Fixture {
  projectRoot: string
  oceanDir: string
  remoteDir: string
  writerDir: string
  dbPath: string
}

const makeFixture = (): Fixture => {
  const base = tmpDir('ocean-index-git-source-')
  const projectRoot = path.join(base, 'project')
  const oceanDir = path.join(projectRoot, '.ocean')
  const remoteDir = path.join(base, 'remote.git')
  const writerDir = path.join(base, 'writer')
  const userData = path.join(base, 'userdata')
  fs.mkdirSync(path.join(oceanDir, 'nodes'), { recursive: true })
  write(
    path.join(oceanDir, 'nodes', 'alpha.md'),
    '---\nname: alpha\nsummary: alpha committed\nreference:\n  - type: resources\n    name: res\n---\n\nalpha remote v1\n',
  )
  write(path.join(oceanDir, 'resources', 'res.md'), '---\nname: res\n---\n\nresource v1\n')

  git(base, 'init', '--bare', '--initial-branch=main', remoteDir)
  git(oceanDir, 'init', '--initial-branch=main')
  git(oceanDir, 'config', 'user.name', 'Ocean Test')
  git(oceanDir, 'config', 'user.email', 'ocean-test@example.invalid')
  git(oceanDir, 'add', '.')
  git(oceanDir, 'commit', '-m', 'v1')
  git(oceanDir, 'remote', 'add', 'origin', remoteDir)
  git(oceanDir, 'push', '-u', 'origin', 'main')

  git(base, 'clone', remoteDir, writerDir)
  git(writerDir, 'config', 'user.name', 'Ocean Writer')
  git(writerDir, 'config', 'user.email', 'ocean-writer@example.invalid')

  return {
    projectRoot,
    oceanDir,
    remoteDir,
    writerDir,
    dbPath: resolveAssetIndexDbPath(userData, projectRoot),
  }
}

const pushWriterCommit = (fixture: Fixture, name: string, body: string): string => {
  write(path.join(fixture.writerDir, 'nodes', `${name}.md`), `---\nname: ${name}\n---\n\n${body}\n`)
  git(fixture.writerDir, 'add', '.')
  git(fixture.writerDir, 'commit', '-m', `add ${name}`)
  git(fixture.writerDir, 'push', 'origin', 'main')
  return git(fixture.writerDir, 'rev-parse', 'HEAD')
}

const readAsset = (dbPath: string, name: string): any => {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return db.prepare('SELECT name, body, content_hash FROM assets WHERE name = ?').get(name)
  } finally {
    db.close()
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Git 数据源索引同步', () => {
  it('没有 upstream 时使用 origin/HEAD', () => {
    const fixture = makeFixture()
    git(fixture.oceanDir, 'branch', '--unset-upstream')
    git(fixture.oceanDir, 'remote', 'set-head', 'origin', '--auto')

    const result = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    expect(result.source).toMatchObject({ mode: 'remote-ref', branch: 'main' })
  })

  it('remote 新 commit：fetch 后索引包含新内容并记录 commit/branch/fetchedAt', () => {
    const fixture = makeFixture()
    const first = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    expect(first.source.mode).toBe('remote-ref')
    expect(first.skipped).toBe(false)
    expect(readAsset(fixture.dbPath, 'alpha').body).toContain('alpha remote v1')

    const commit = pushWriterCommit(fixture, 'gamma', 'gamma from remote commit')
    const second = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })

    expect(second.skipped).toBe(false)
    expect(second.source).toMatchObject({ mode: 'remote-ref', commit, branch: 'main' })
    expect(readAsset(fixture.dbPath, 'gamma').body).toContain('gamma from remote commit')
    expect(readAssetIndexFileState(fixture.dbPath)).toMatchObject({
      schemaVersion: ASSET_INDEX_SCHEMA_VERSION,
      sourceMode: 'remote-ref',
      sourceCommit: commit,
      sourceBranch: 'main',
    })
  })

  it('本地工作树改动但未提交：不进入索引', () => {
    const fixture = makeFixture()
    buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    write(
      path.join(fixture.oceanDir, 'nodes', 'alpha.md'),
      '---\nname: alpha\n---\n\nUNCOMMITTED local change\n',
    )
    write(path.join(fixture.oceanDir, 'nodes', 'untracked.md'), '---\nname: untracked\n---\n\nUNCOMMITTED\n')

    const result = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    expect(result.skipped).toBe(true)
    expect(readAsset(fixture.dbPath, 'alpha').body).not.toContain('UNCOMMITTED')
    expect(readAsset(fixture.dbPath, 'untracked')).toBeUndefined()
    expect(readAssetIndexWorktreeState(fixture.projectRoot).dirtyCount).toBeGreaterThanOrEqual(2)
  })

  it('fetch 失败：保留旧 remote-ref 索引并标记同步失败，不静默回落覆盖', () => {
    const fixture = makeFixture()
    const first = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    const localHead = git(fixture.oceanDir, 'rev-parse', 'HEAD')
    git(fixture.oceanDir, 'remote', 'set-url', 'origin', path.join(path.dirname(fixture.remoteDir), 'missing.git'))

    const result = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    expect(result.skipped).toBe(true)
    expect(result.fetchFailed).toBe(true)
    expect(result.source.mode).toBe('local-head')
    expect(result.source.fetchError).toBeTruthy()
    expect(readAssetIndexFileState(fixture.dbPath)).toMatchObject({
      sourceMode: 'remote-ref',
      sourceCommit: first.source.commit,
      sourceBranch: 'main',
      sourceFetchedAt: first.source.fetchedAt,
    })
    expect(first.source.commit).toBe(localHead)
  })

  it('commit 未变：第二次构建跳过且不改写索引文件', () => {
    const fixture = makeFixture()
    const first = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    const before = fs.statSync(fixture.dbPath)
    const hashBefore = readAsset(fixture.dbPath, 'alpha').content_hash

    const second = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    const after = fs.statSync(fixture.dbPath)

    expect(second.skipped).toBe(true)
    expect(second.source.commit).toBe(first.source.commit)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(readAsset(fixture.dbPath, 'alpha').content_hash).toBe(hashBefore)
  })

  it('仓库不可用：回落工作树并明确记录 worktree 模式', () => {
    const fixture = makeFixture()
    buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    fs.renameSync(path.join(fixture.oceanDir, '.git'), path.join(fixture.oceanDir, '.git.unavailable'))
    write(path.join(fixture.oceanDir, 'nodes', 'alpha.md'), '---\nname: alpha\n---\n\nworking tree fallback\n')

    const result = buildAssetIndexFromSource({ root: fixture.projectRoot, dbPath: fixture.dbPath })
    expect(result.source.mode).toBe('worktree')
    expect(readAsset(fixture.dbPath, 'alpha').body).toContain('working tree fallback')
    expect(readAssetIndexFileState(fixture.dbPath)).toMatchObject({
      sourceMode: 'worktree',
      sourceFetchedAt: null,
    })
  })
})
