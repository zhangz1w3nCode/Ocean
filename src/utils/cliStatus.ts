export interface CliCheckResult {
  installed: boolean
  working: boolean
  version: string | null
  cliVersion: string | null
  appVersion: string | null
  commandPath: string | null
  wrapperPath: string | null
  /** 向后兼容的派生布尔（shellState === 'found'），不再参与可用性判定。 */
  shellPath: boolean
  /** 登录 shell 辅助信息：'found' | 'unknown'（unknown = 超时/alias/function/非路径/异常）。 */
  shellState?: 'found' | 'unknown'
  shellPathReason?: string | null
  appPath: boolean
  /** 探测结果三态：'ok' 成功 / 'failed' 确定失败 / 'unknown' 超时或无法判定（不当作确定失败）。 */
  workingState?: 'ok' | 'failed' | 'unknown'
  error: string | null
}

// 可用性只看真实执行结果：已经解析出的绝对路径执行 --version --json 成功即 working。
// appPath / shellPath 均只作提示，不参与判定。
export function isCliUsable(status: CliCheckResult | null | undefined): boolean {
  return !!status?.installed && status.working === true
}

/**
 * 文案翻译函数：需绑定 settings 命名空间（调用方传 react-i18next 的 t）。
 * 文案本体在 src/i18n/locales/{zh-CN,en-US}/settings.json 的 general.cli 下。
 */
export type CliTranslate = (key: string, options?: Record<string, unknown>) => string

export function getCliPathHint(status: CliCheckResult | null | undefined, t: CliTranslate): string | null {
  if (!status?.installed || !status.working) return null
  const target = status.commandPath || t('general.cli.targetFallback')
  if (status.shellState === 'found') {
    return t('general.cli.pathHint.found', { target })
  }
  // unknown（超时 / alias / function / 非路径输出 / 未检测到）按中性提示展示，不显示成错误。
  return t('general.cli.pathHint.unknown', { target })
}

export function getCliStatusText(status: CliCheckResult | null | undefined, t: CliTranslate): string {
  if (!status?.installed) return t('general.cli.status.missing')
  if (isCliUsable(status)) return t('general.cli.status.ok')
  // 超时/无法判定属于 unknown：不误报「未安装」，也不提示「请重新安装」（避免误导用户重装修一个可能只是探测超时的 CLI）。
  if (status.workingState === 'unknown') return t('general.cli.status.unknown')
  return t('general.cli.status.failed')
}

export function canInstallCli(status: CliCheckResult | null | undefined): boolean {
  // 未安装 → 需要「安装 CLI」。
  if (!status?.installed) return true
  // 探测超时属于 unknown，尚未确认坏掉：不给「重新安装 CLI」，避免误导用户重装修一个可能只是超时的 CLI。
  if (status.workingState === 'unknown') return false
  // 已安装且命令可执行时，重装无法修复 PATH 可见性，也不再提供误导性的重装入口。
  return !status.working
}

export type CliToastType = 'success' | 'error' | 'warning' | 'info'
export interface CliToast {
  text: string
  type: CliToastType
}

/** 刷新/检测后的 CLI toast 文案（纯函数，便于单测断言三态语义）。 */
export function getCliCheckToast(status: CliCheckResult | null | undefined, t: CliTranslate): CliToast {
  if (isCliUsable(status)) return { text: t('general.cli.toast.ok'), type: 'success' }
  // unknown（探测超时）：中性提示，绝不出现「无法正常运行」这类确定失败措辞。
  if (status?.installed && status.workingState === 'unknown') {
    return { text: t('general.cli.toast.unknown'), type: 'info' }
  }
  if (status?.installed && !status.working) {
    return { text: t('general.cli.toast.failed'), type: 'warning' }
  }
  if (status?.installed) return { text: getCliStatusText(status, t), type: 'warning' }
  return { text: t('general.cli.toast.missing'), type: 'info' }
}

/** 安装完成后再检测得到的 CLI toast 文案（纯函数，unknown 同样给中性提示）。 */
export function getCliInstallToast(
  status: CliCheckResult | null | undefined,
  fallbackTarget: string,
  t: CliTranslate,
): CliToast {
  if (isCliUsable(status)) {
    const hint = getCliPathHint(status, t)
    return {
      text: hint ? t('general.cli.toast.installOkWithHint', { hint }) : t('general.cli.toast.installOk'),
      type: 'success',
    }
  }
  if (status?.installed && status.workingState === 'unknown') {
    return { text: t('general.cli.toast.unknown'), type: 'info' }
  }
  if (status?.installed && !status.working) {
    return { text: t('general.cli.toast.installFailedWarn'), type: 'warning' }
  }
  return { text: t('general.cli.toast.installTarget', { target: fallbackTarget }), type: 'warning' }
}
