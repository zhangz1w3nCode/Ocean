import { createRequire } from 'node:module'

/** node:sqlite 与 bun:sqlite 的最小公共形状。 */
export interface SqliteStatement {
  run(...params: any[]): { lastInsertRowid: number | bigint; changes: number | bigint }
  get(...params: any[]): any
  all(...params: any[]): any[]
}

export interface Database {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}

export interface SqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => Database
}

let cached: SqliteModule | null = null

/**
 * 桌面（Node 24）用 node:sqlite，编译后的 Bun CLI 用 bun:sqlite。
 * 两者通过同一个最小适配器暴露 DatabaseSync，索引构建/查询代码保持单份。
 */
export function loadSqlite(): SqliteModule {
  if (cached) return cached
  const requireFromCwd = createRequire(`${process.cwd()}/package.json`)
  const isBun = typeof (globalThis as any).Bun !== 'undefined'
  const raw = requireFromCwd(isBun ? `bun:${'sqlite'}` : 'node:sqlite') as any
  if (!isBun) {
    cached = raw as SqliteModule
    return cached
  }
  const BunDatabase = raw.Database
  if (typeof BunDatabase !== 'function') throw new Error('bun:sqlite Database is unavailable')
  cached = {
    DatabaseSync: class implements Database {
      private db: any

      constructor(dbPath: string, options?: { readOnly?: boolean }) {
        this.db = new BunDatabase(dbPath, options?.readOnly
          ? { readonly: true, create: false }
          : { create: true })
      }

      exec(sql: string): void {
        this.db.exec(sql)
      }

      prepare(sql: string): SqliteStatement {
        return this.db.prepare(sql)
      }

      close(): void {
        this.db.close()
      }
    },
  }
  return cached
}
