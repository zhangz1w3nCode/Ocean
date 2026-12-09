/**
 * 技能资源目录的「文本文件」筛选：桌面端 list-skill-resources 的唯一实现（可单测）。
 *
 * 渲染进程只能拿到字符串，自己无法判断磁盘文件是不是文本：判定必须在主进程用
 * electron/core/review-paths.ts 的 isSnapshotTextFile 完成，与写入门禁（saveAsset）、
 * 快照收集（collectLiveAssetFiles）、通过时清理（pruneLiveToSnapshot）共用同一份规则。
 * 历史上草稿加载只看扩展名，于是 GBK 编码的 `scripts/*.md` 被读成 U+FFFD 再写回，
 * 5 字节变成 10 字节、不可逆（P1-A）。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { isSnapshotTextFile } from '../../core/review-paths'

export interface SkillResourceListing {
  // 目录下的全部文件（保持旧语义：列表用）
  files: string[]
  // 可以安全读成字符串的文件（草稿只加载这些）
  textFiles: string[]
  // 非文本文件（二进制 / 非 UTF-8 文本）：不纳入草稿，磁盘原文件保持不变
  nonTextFiles: string[]
}

// assetSkillDir = .ocean/skills/<name>；resourceType = scripts | references | examples
export function listSkillResourceFiles(assetSkillDir: string, resourceType: string): SkillResourceListing {
  const dir = path.join(assetSkillDir, String(resourceType ?? ''))
  if (!fs.existsSync(dir)) return { files: [], textFiles: [], nonTextFiles: [] }
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => item.name)
    .sort()
  const textFiles: string[] = []
  const nonTextFiles: string[] = []
  for (const name of files) {
    // relPath 里的目录层级只用于判定（这里都是 scripts/<name> 这类两层）
    if (isSnapshotTextFile(`${resourceType}/${name}`, path.join(dir, name))) textFiles.push(name)
    else nonTextFiles.push(name)
  }
  return { files, textFiles, nonTextFiles }
}