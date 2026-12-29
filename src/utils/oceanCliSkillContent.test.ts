import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REFERENCE_SUBCOMMANDS } from '../../electron/source/cli/reference'
import { getOceanCliSkillContent, SKILL_CONTENT, SKILL_CONTENT_EN, SKILL_NAME } from './oceanCliSkillContent'

// 这个文件守的是「生成源」本身：设置页安装与 scripts/gen-ocean-cli-skill.mjs 都读同一份常量，
// 所以这里既断言模板内容，也跑一遍脚本确认产物与常量逐字一致。

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const genScript = path.join(repoRoot, 'scripts', 'gen-ocean-cli-skill.mjs')

// 位置对比用：小节标题的唯一性也顺带被这里验证
const indexOfSection = (title: string): number => {
  const at = SKILL_CONTENT.indexOf(title)
  expect(at, `模板缺少小节: ${title}`).toBeGreaterThanOrEqual(0)
  expect(SKILL_CONTENT.indexOf(title, at + 1), `小节重复: ${title}`).toBe(-1)
  return at
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// `ocean reference <sub>` 之后必须是非标识符字符（空白 / 行尾 / 标点）。
// 旧写法用 toContain('ocean reference in') 会被 'ocean reference init ...' 前缀满足：
// 删掉 `in` 那一行也不会失败（P2-7 假阴性）。这里用词边界正则堵住。
const hasReferenceSubcommand = (content: string, subcommand: string): boolean =>
  new RegExp(`ocean reference ${escapeRegExp(subcommand)}(?![A-Za-z0-9_-])`).test(content)

// 模板 / README 中 reference 文档必须覆盖 CLI 导出的全部子命令、核心 flag 与 doctor 退出码语义。
const expectReferenceCoverage = (content: string): void => {
  for (const subcommand of REFERENCE_SUBCOMMANDS) {
    expect(hasReferenceSubcommand(content, subcommand), `缺少子命令: ocean reference ${subcommand}`).toBe(true)
  }
  for (const flag of ['--reference', '--center', '--depth', '--format']) {
    expect(content, `缺少 flag: ${flag}`).toContain(flag)
  }
  const doctorLine = content.split('\n').find((line) => hasReferenceSubcommand(line, 'doctor'))
  expect(doctorLine, '缺少 ocean reference doctor 命令行').toBeDefined()
  expect(doctorLine).toContain('error')
  expect(doctorLine).toContain('exit 1')
}

describe('ocean-cli skill 生成源', () => {
  it('导出与安装产物一致的 skill 名和 frontmatter', () => {
    expect(SKILL_NAME).toBe('ocean-cli')
    expect(SKILL_CONTENT.startsWith('---\nname: ocean-cli\n')).toBe(true)
    expect(SKILL_CONTENT.endsWith('\n')).toBe(true)
    expect(SKILL_CONTENT.endsWith('\n\n')).toBe(false)
  })

  it('覆盖审核命名空间的全部子命令', () => {
    for (const command of [
      'ocean review status [--json]',
      'ocean review init',
      'ocean review branch <name>',
      'ocean review list [--status pending\\|approved\\|rejected] [--type <kind>] [--json]',
      'ocean review show <type> <name> <timestamp> [--diff] [--json]',
      'ocean review diff <type> <name> <timestamp> [--context N] [--json]',
      'ocean review approve <type> <name> <timestamp> --by <by> [--message <text>] [--force] [--allow-self-approve]',
      'ocean review reject <type> <name> <timestamp> --reason <text>',
      'ocean review sync [--apply] [--json]',
    ]) {
      expect(SKILL_CONTENT, `缺少命令: ${command}`).toContain(command)
    }
  })

  it('覆盖 reference 全部子命令、核心 flags 与 doctor 退出码说明，且缺失时断言会失败', () => {
    expectReferenceCoverage(SKILL_CONTENT)

    // 变异自测：分别删掉 out / in，同一组断言都必须失败，证明防漂移测试不是空转。
    const removeOut = SKILL_CONTENT.replace('ocean reference out ', 'ocean reference removed ')
    expect(removeOut).not.toBe(SKILL_CONTENT)
    expect(() => expectReferenceCoverage(removeOut)).toThrow(/缺少子命令/)

    // `in` 是最容易假阳性的一个：它必须是 `ocean reference in `（后接空白），不能被 `init` 前缀满足。
    const removeIn = SKILL_CONTENT.replace('ocean reference in ', 'ocean reference removed ')
    expect(removeIn).not.toBe(SKILL_CONTENT)
    expect(() => expectReferenceCoverage(removeIn)).toThrow(/缺少子命令/)
  })

  it('README / README_CN 也覆盖 reference 全部子命令（防文档漂移）', () => {
    for (const file of ['README.md', 'README_CN.md']) {
      const content = fs.readFileSync(path.join(repoRoot, file), 'utf8')
      expectReferenceCoverage(content)
    }
  })

  it('写明一键同步的边界：排除项不写入不 stage、二进制原样入库、不动队列、幂等、无改动不提交', () => {
    expect(SKILL_CONTENT).toContain('一键同步（`review sync`）')
    expect(SKILL_CONTENT).toContain('`--apply`')
    expect(SKILL_CONTENT).toContain('stalePending')
    expect(SKILL_CONTENT).toContain('skippedCounts')
    expect(SKILL_CONTENT).toContain('chore(review): 同步 N 个资产')
    expect(SKILL_CONTENT).toContain('资产已是最新，无需同步')
    // 二进制/非 UTF-8：不补审核标记但必须原样入库（不是排除项）
    expect(SKILL_CONTENT).toContain('原样入库')
    expect(SKILL_CONTENT).toContain('binaryFiles')
    for (const reason of ['instance', 'git-dir', 'ds-store', 'review-meta', 'outside-snapshot']) {
      expect(SKILL_CONTENT, `缺少排除原因: ${reason}`).toContain(`\`${reason}\``)
    }
    expect(SKILL_CONTENT).not.toContain('`non-text`')
  })

  it('写明首次同步门禁：initialCommit 判定、已同步不重复提交', () => {
    expect(SKILL_CONTENT).toContain('首次同步门禁')
    expect(SKILL_CONTENT).toContain('initialCommit')
    expect(SKILL_CONTENT).toContain('review-git.json')
    expect(SKILL_CONTENT).toContain('syncState')
    expect(SKILL_CONTENT).toContain('alreadySynced')
    expect(SKILL_CONTENT).toContain('已同步')
  })

  it('写明托管态约定：入队输出、线上不变、结构性操作被拒、越序通过需 --force', () => {
    expect(SKILL_CONTENT).toContain('queued <kind>/<name>/<timestamp>')
    expect(SKILL_CONTENT).toContain('线上文件不变')
    expect(SKILL_CONTENT).toContain('delete')
    expect(SKILL_CONTENT).toContain('rename')
    expect(SKILL_CONTENT).toContain('domain update')
    expect(SKILL_CONTENT).toContain('--force')
  })

  it('写明无内容变更不入队：审核与托管小节、工作流草稿 save 共用这一句', () => {
    const sentence = '与线上无差异，未入队'
    const review = indexOfSection('### 审核与托管（review）')
    const diff = indexOfSection('### 版本对比（diff）')
    const workflowDraft = indexOfSection('### 工作流设计/绘制相关命令')
    // 审核与托管小节的约定里必须有（位置落在 review 与 diff 之间）
    const first = SKILL_CONTENT.indexOf(sentence)
    expect(first).toBeGreaterThan(review)
    expect(first).toBeLessThan(diff)
    // 工作流草稿 save 同样适用（不能只写在 review 小节）
    expect(SKILL_CONTENT.indexOf(sentence, workflowDraft)).toBeGreaterThan(workflowDraft)
    // 口径与实现一致：剥离审核字段后比较，仅改审核字段也算无差异
    expect(SKILL_CONTENT).toContain('无内容变更不入队')
    expect(SKILL_CONTENT).toContain('仅改审核字段的保存同样视为无内容变更')
    for (const field of ['reviewStatus', 'reviewedAt', 'reviewReason']) {
      expect(SKILL_CONTENT).toContain(field)
    }
  })

  it('写明 diff 口径：只剥离审核字段', () => {
    expect(SKILL_CONTENT).toContain('只剥离审核字段')
    for (const field of ['reviewStatus', 'reviewedAt', 'reviewReason']) {
      expect(SKILL_CONTENT).toContain(field)
    }
    // 真实元信息变更必须仍可见，不能被「剥审核字段」误伤
    expect(SKILL_CONTENT).toContain('description')
    expect(SKILL_CONTENT).toContain('tags')
    expect(SKILL_CONTENT).toContain('无内容变化（仅审核字段变化）')
  })

  it('写明顶层 ocean diff：两个已通过版本之间，且与 review diff 分工明确', () => {
    expect(SKILL_CONTENT).toContain('ocean diff <kind> <name> --from <ref> [--to <ref>] [--context N] [--json]')
    expect(SKILL_CONTENT).toContain('两个已通过版本')
    expect(SKILL_CONTENT).toContain('待审快照')
    // 目录型资产的状态标记与运行期目录排除
    expect(SKILL_CONTENT).toContain('`M`')
    expect(SKILL_CONTENT).toContain('`A`')
    expect(SKILL_CONTENT).toContain('`D`')
    expect(SKILL_CONTENT).toContain('instance/')
  })

  it('知识只剩「线上即已通过」，不残留 status 旧语义', () => {
    expect(SKILL_CONTENT).toContain('线上即已通过')
    expect(SKILL_CONTENT).toContain('检索**线上全部知识**')
    expect(SKILL_CONTENT).not.toContain('status=validated')
    expect(SKILL_CONTENT).not.toContain('status: validated')
    expect(SKILL_CONTENT).not.toContain('status 回退')
    expect(SKILL_CONTENT).not.toContain('status 为 pending')
  })

  it('Agent 自循环在 save 之后接 review approve', () => {
    expect(SKILL_CONTENT).toContain('`save`')
    expect(SKILL_CONTENT).toContain('ocean review approve workflows <name> <timestamp>')
    // 创建资产也要落到 approve，否则托管态只入队不落盘
    expect(SKILL_CONTENT).toContain('ocean review approve <kind> <name> <timestamp>')
  })

  it('小节顺序：review → diff → reference → 工作流', () => {
    const review = indexOfSection('### 审核与托管（review）')
    const diff = indexOfSection('### 版本对比（diff）')
    const reference = indexOfSection('### 引用关系（reference）')
    const workflow = indexOfSection('### 工作流相关')
    expect(review).toBeLessThan(diff)
    expect(diff).toBeLessThan(reference)
    expect(reference).toBeLessThan(workflow)
  })
})

describe('scripts/gen-ocean-cli-skill.mjs', () => {
  it('在 tmp 项目根生成与常量逐字一致的 SKILL.md', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-skill-test-'))
    try {
      execFileSync(process.execPath, [genScript, tmpRoot], { cwd: repoRoot, encoding: 'utf8' })
      const target = path.join(tmpRoot, '.ocean', 'skills', 'ocean-cli', 'SKILL.md')
      expect(fs.existsSync(target)).toBe(true)
      expect(fs.readFileSync(target, 'utf8')).toBe(SKILL_CONTENT)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it('--out 把同一份内容写到任意路径（bot 家目录那种 skill 根）', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-skill-out-'))
    try {
      const target = path.join(tmpRoot, 'skills', 'ocean-cli', 'SKILL.md')
      execFileSync(process.execPath, [genScript, '--out', target], { cwd: repoRoot, encoding: 'utf8' })
      expect(fs.readFileSync(target, 'utf8')).toBe(SKILL_CONTENT)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it('未知参数直接失败（不静默写文件）', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-skill-bad-'))
    try {
      let failed = false
      try {
        execFileSync(process.execPath, [genScript, tmpRoot, '--nope'], { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' })
      } catch {
        failed = true
      }
      expect(failed).toBe(true)
      expect(fs.existsSync(path.join(tmpRoot, '.ocean'))).toBe(false)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 60_000)
})

// 中文版里所有反引号包裹的 ocean 命令（含子命令与 flag）都必须原样出现在英文版里：
// 英文版只翻译说明文字，命令表与参数不允许漂移。
const oceanCommands = (content: string): string[] => {
  const found = new Set<string>()
  for (const match of content.matchAll(/`(ocean [^`]+)`/g)) {
    // `<旧ref>` / `<old ref>` 是示例占位符、不是命令本身，先归一化再比较。
    const normalized = match[1].replace(/--from <(旧ref|old ref)>/g, '--from <ref>')
    if (/[\u4e00-\u9fff]/.test(normalized)) continue
    found.add(normalized)
  }
  return [...found].sort()
}

const headingCount = (content: string, prefix: string): number =>
  content.split('\n').filter((line) => line.startsWith(prefix)).length

describe('ocean-cli skill 英文版', () => {
  it('frontmatter 结构一致，正文不含中文', () => {
    expect(SKILL_CONTENT_EN.startsWith('---\nname: ocean-cli\n')).toBe(true)
    expect(SKILL_CONTENT_EN.endsWith('\n')).toBe(true)
    expect(SKILL_CONTENT_EN.endsWith('\n\n')).toBe(false)
    expect(SKILL_CONTENT_EN).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('命令表与中文版完全一致（命令 + flag 集合逐条对齐）', () => {
    const zh = oceanCommands(SKILL_CONTENT)
    const en = oceanCommands(SKILL_CONTENT_EN)
    expect(zh.length).toBeGreaterThan(30)
    expect(en).toEqual(zh)
    expectReferenceCoverage(SKILL_CONTENT_EN)
  })

  it('小节与表格结构与中文版一一对应', () => {
    expect(headingCount(SKILL_CONTENT_EN, '### ')).toBe(headingCount(SKILL_CONTENT, '### '))
    expect(headingCount(SKILL_CONTENT_EN, '| ')).toBe(headingCount(SKILL_CONTENT, '| '))
    expect(headingCount(SKILL_CONTENT_EN, '## ')).toBe(headingCount(SKILL_CONTENT, '## '))
    expect(SKILL_CONTENT_EN).toContain('chore(review): sync N assets')
    expect(SKILL_CONTENT_EN).toContain('assets are already up to date, nothing to sync')
  })

  it('按语言选择：en-US 英文版，其余中文原文', () => {
    expect(getOceanCliSkillContent('en-US')).toBe(SKILL_CONTENT_EN)
    expect(getOceanCliSkillContent('zh-CN')).toBe(SKILL_CONTENT)
    expect(getOceanCliSkillContent('fr-FR')).toBe(SKILL_CONTENT)
  })
})

describe('scripts/gen-ocean-cli-skill.mjs 语言选择', () => {
  it('--lang en-US 生成与英文常量逐字一致的产物', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-skill-en-'))
    try {
      const target = path.join(tmpRoot, 'SKILL.md')
      execFileSync(process.execPath, [genScript, '--out', target, '--lang', 'en-US'], { cwd: repoRoot, encoding: 'utf8' })
      expect(fs.readFileSync(target, 'utf8')).toBe(SKILL_CONTENT_EN)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it('未显式指定语言时读项目 general.json：en-US 出英文，缺失/非法回落中文', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-skill-lang-'))
    try {
      const settingsDir = path.join(tmpRoot, '.ocean', 'setting')
      fs.mkdirSync(settingsDir, { recursive: true })
      fs.writeFileSync(path.join(settingsDir, 'general.json'), JSON.stringify({ language: 'en-US' }), 'utf8')
      const target = path.join(tmpRoot, 'out', 'SKILL.md')
      execFileSync(process.execPath, [genScript, tmpRoot, '--out', target], { cwd: repoRoot, encoding: 'utf8' })
      expect(fs.readFileSync(target, 'utf8')).toBe(SKILL_CONTENT_EN)

      fs.writeFileSync(path.join(settingsDir, 'general.json'), JSON.stringify({ language: 'xx-YY' }), 'utf8')
      execFileSync(process.execPath, [genScript, tmpRoot, '--out', target], { cwd: repoRoot, encoding: 'utf8' })
      expect(fs.readFileSync(target, 'utf8')).toBe(SKILL_CONTENT)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it('--lang 非法值直接失败，不写文件', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-skill-badlang-'))
    try {
      let failed = false
      try {
        execFileSync(process.execPath, [genScript, tmpRoot, '--lang', 'klingon'], { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' })
      } catch {
        failed = true
      }
      expect(failed).toBe(true)
      expect(fs.existsSync(path.join(tmpRoot, '.ocean'))).toBe(false)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 60_000)
})
