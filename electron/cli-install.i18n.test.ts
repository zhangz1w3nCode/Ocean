import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const requireCjs = createRequire(import.meta.url)

const cliInstall = requireCjs('./cli-install.cjs') as {
  installCli: (opts: { binaryPath?: string; lang?: string }) => {
    success: boolean
    error?: string
  }
}

// binaryPath 不存在时 installCli 在写任何文件前就返回，无副作用，适合验证默认/显式语言。
describe('cli-install 安装提示本地化', () => {
  it('缺省（不传 lang）保持中文，向后兼容既有调用与测试', () => {
    const result = cliInstall.installCli({ binaryPath: '/no/such/ocean-binary' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('CLI 二进制未找到')
    expect(result.error).toContain('请先运行 build:cli')
  })

  it('lang=en-US 时错误提示为英文', () => {
    const result = cliInstall.installCli({ binaryPath: '/no/such/ocean-binary', lang: 'en-US' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('CLI binary not found')
    expect(result.error).toContain('Run build:cli first')
  })

  it('非法 lang 回落中文', () => {
    const result = cliInstall.installCli({ binaryPath: '/no/such/ocean-binary', lang: 'fr' })
    expect(result.error).toContain('CLI 二进制未找到')
  })
})
