import { beforeAll, describe, expect, it } from 'vitest'
import {
  canInstallCli,
  getCliCheckToast,
  getCliInstallToast,
  getCliStatusText,
  isCliUsable,
  type CliCheckResult,
  type CliTranslate,
} from './cliStatus'
import i18n, { initI18n } from '../i18n'

// 文案已在 i18n 资源里：这里用真实 zh-CN 资源断言中文语义（含「unknown 不得出现重装/无法正常运行」）。
let t: CliTranslate

beforeAll(async () => {
  await initI18n('zh-CN')
  // cliStatus 的 key 都在 settings 命名空间下
  t = (key, options) => i18n.t(key, { ns: 'settings', ...(options ?? {}) })
})

// PR #142 第五轮：unknown 态 UI 语义（不给重装按钮、toast 中性，不含「无法正常运行」）。
const make = (over: Partial<CliCheckResult>): CliCheckResult => ({
  installed: true,
  working: false,
  version: null,
  cliVersion: null,
  appVersion: '0.0.18',
  commandPath: '/opt/homebrew/bin/ocean',
  wrapperPath: '/opt/homebrew/bin/ocean',
  shellPath: false,
  shellState: 'unknown',
  shellPathReason: 'timeout',
  appPath: false,
  workingState: 'unknown',
  error: 'timeout',
  ...over,
})

describe('cliStatus unknown / failed 语义', () => {
  it('unknown（探测超时）：不给重装按钮，文案中性且 toast 不含「无法正常运行」', () => {
    const unknown = make({ workingState: 'unknown', error: 'timeout' })

    // 1) 不给「重新安装 CLI」按钮
    expect(canInstallCli(unknown)).toBe(false)
    // 2) 主状态文案中性：不提示重装、不误报无法运行
    expect(getCliStatusText(unknown, t)).not.toContain('重新安装')
    expect(getCliStatusText(unknown, t)).not.toContain('无法正常运行')
    // 3) 刷新/安装 toast 都中性，且明确说明状态未知
    for (const toast of [
      getCliCheckToast(unknown, t),
      getCliInstallToast(unknown, '/opt/homebrew/bin/ocean', t),
    ]) {
      expect(toast.text).not.toContain('无法正常运行')
      expect(toast.text).toContain('状态未知')
      expect(toast.text).not.toContain('重新安装')
    }
  })

  it('failed（坏文件）：给重装入口，toast 提示无法正常运行', () => {
    const failed = make({ workingState: 'failed', error: 'spawn-error' })

    expect(isCliUsable(failed)).toBe(false)
    expect(canInstallCli(failed)).toBe(true)
    expect(getCliStatusText(failed, t)).toContain('无法正常运行')
    expect(getCliCheckToast(failed, t).text).toContain('无法正常运行')
    expect(getCliInstallToast(failed, failed.commandPath as string, t).text).toContain('无法正常运行')
  })

  it('ok（可用）：不要求重装，toast 为成功', () => {
    const ok = make({ working: true, workingState: 'ok', version: '0.0.18', cliVersion: '0.0.18', error: null })

    expect(isCliUsable(ok)).toBe(true)
    expect(canInstallCli(ok)).toBe(false)
    expect(getCliCheckToast(ok, t).type).toBe('success')
    expect(getCliInstallToast(ok, ok.commandPath as string, t).type).toBe('success')
  })

  it('未安装：需要「安装 CLI」，toast 为未安装', () => {
    const missing = make({ installed: false, working: false, workingState: undefined, commandPath: null, wrapperPath: null })

    expect(canInstallCli(missing)).toBe(true)
    expect(getCliCheckToast(missing, t).text).toBe('CLI 未安装')
  })
})
