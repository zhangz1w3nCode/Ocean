export interface CliCheckResult {
  installed: boolean
  working: boolean
  version: string | null
  cliVersion: string | null
  appVersion: string | null
  commandPath: string | null
  wrapperPath: string | null
  shellPath: boolean
  appPath: boolean
  error: string | null
}

export function isCliUsable(status: CliCheckResult | null | undefined): boolean {
  if (!status?.installed || !status.working) return false
  // shell 探测失败时只看 appPath；任一环境可见即视为可用。
  return status.shellPath === true || status.appPath === true
}

export function getCliPathHint(status: CliCheckResult | null | undefined): string | null {
  if (!status?.installed || !status.working) return null
  const target = status.commandPath || '安装目录'
  if (!status.shellPath && status.appPath) {
    return `已安装到 ${target}，App 已注入该目录；若终端仍不可用请将该目录加入 shell PATH`
  }
  if (status.shellPath && !status.appPath) {
    return `已安装到 ${target}，登录 shell 已可用；App 未解析到该命令，请检查 PATH 注入`
  }
  return null
}

export function getCliStatusText(status: CliCheckResult | null | undefined): string {
  if (!status?.installed) return '未安装'
  if (isCliUsable(status)) return '已安装且可用'
  if (!status.working) return '已安装但无法正常运行，请重新安装'
  const target = status.commandPath || '安装目录'
  return `已安装到 ${target}，但 App 与登录 shell 均未解析到该命令；请检查安装目录与 PATH`
}

export function canInstallCli(status: CliCheckResult | null | undefined): boolean {
  // 已安装且命令可执行时，重装无法修复 PATH 可见性，不再提供误导性的重装入口。
  return !status?.installed || !status.working
}
