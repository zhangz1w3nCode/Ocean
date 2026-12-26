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

export function getCliPathHint(status: CliCheckResult | null | undefined): string | null {
  if (!status?.installed || !status.working) return null
  const target = status.commandPath || '安装目录'
  if (status.shellState === 'found') {
    return `已安装到 ${target}，你的 shell 里也能直接运行 ocean`
  }
  // unknown（超时 / alias / function / 非路径输出 / 未检测到）按中性提示展示，不显示成错误。
  return `已安装到 ${target}，未检测到 shell 内置命令，可手动把该目录加入 PATH`
}

export function getCliStatusText(status: CliCheckResult | null | undefined): string {
  if (!status?.installed) return '未安装'
  if (isCliUsable(status)) return '已安装且可用'
  // 超时/无法判定属于 unknown：不误报「未安装」，也不提示「请重新安装」（避免误导用户重装修一个可能只是探测超时的 CLI）。
  if (status.workingState === 'unknown') return '已安装，状态未知（探测超时）'
  return '已安装但无法正常运行，请重新安装'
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
export function getCliCheckToast(status: CliCheckResult | null | undefined): CliToast {
  if (isCliUsable(status)) return { text: 'CLI 已安装且可用', type: 'success' }
  // unknown（探测超时）：中性提示，绝不出现「无法正常运行」这类确定失败措辞。
  if (status?.installed && status.workingState === 'unknown') {
    return { text: 'CLI 状态未知：探测超时，可稍后刷新', type: 'info' }
  }
  if (status?.installed && !status.working) {
    return { text: 'CLI 已安装但无法正常运行', type: 'warning' }
  }
  if (status?.installed) return { text: getCliStatusText(status), type: 'warning' }
  return { text: 'CLI 未安装', type: 'info' }
}

/** 安装完成后再检测得到的 CLI toast 文案（纯函数，unknown 同样给中性提示）。 */
export function getCliInstallToast(
  status: CliCheckResult | null | undefined,
  fallbackTarget: string,
): CliToast {
  if (isCliUsable(status)) {
    const hint = getCliPathHint(status)
    return { text: hint ? `CLI 安装成功。${hint}` : 'CLI 安装成功，已可用', type: 'success' }
  }
  if (status?.installed && status.workingState === 'unknown') {
    return { text: 'CLI 状态未知：探测超时，可稍后刷新', type: 'info' }
  }
  if (status?.installed && !status.working) {
    return { text: 'CLI 已安装，但无法正常运行', type: 'warning' }
  }
  return { text: `CLI 已安装到 ${fallbackTarget}，但暂时无法确认可用性`, type: 'warning' }
}
