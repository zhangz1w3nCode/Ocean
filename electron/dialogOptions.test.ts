import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { createRequire } from 'node:module'

const requireCjs = createRequire(import.meta.url)

type Filter = { name: string; extensions: string[] }
type DialogOptions = {
  title?: string
  buttonLabel?: string
  properties?: string[]
  filters?: Filter[]
  defaultPath?: string
}

const dialogOptions = requireCjs('./dialogOptions.cjs') as {
  buildOpenFolderDialogOptions: (lang?: unknown) => DialogOptions
  buildExportWorkflowDialogOptions: (lang?: unknown, opts?: { defaultFileName?: string; downloadsDir?: string }) => DialogOptions
  buildImportWorkflowDialogOptions: (lang?: unknown) => DialogOptions
}

describe('原生对话框参数构造', () => {
  it('open-folder-dialog 的 title/buttonLabel 随语言切换', () => {
    expect(dialogOptions.buildOpenFolderDialogOptions('zh-CN')).toEqual({
      properties: ['openDirectory', 'createDirectory'],
      title: '选择项目文件夹',
      buttonLabel: '选择',
    })
    expect(dialogOptions.buildOpenFolderDialogOptions('en-US')).toEqual({
      properties: ['openDirectory', 'createDirectory'],
      title: 'Select Project Folder',
      buttonLabel: 'Select',
    })
  })

  it('export save dialog 的 title/filter/defaultPath 正确（zh 与 en）', () => {
    const zh = dialogOptions.buildExportWorkflowDialogOptions('zh-CN', {
      defaultFileName: '我的工作流.zip',
      downloadsDir: '/downloads',
    })
    expect(zh.title).toBe('导出工作流')
    expect(zh.buttonLabel).toBe('导出')
    expect(zh.filters).toEqual([{ name: 'Ocean 工作流包', extensions: ['zip'] }])
    expect(zh.defaultPath).toBe(path.join('/downloads', '我的工作流.zip'))

    const en = dialogOptions.buildExportWorkflowDialogOptions('en-US', { downloadsDir: '/downloads' })
    expect(en.title).toBe('Export Workflow')
    expect(en.buttonLabel).toBe('Export')
    expect(en.filters).toEqual([{ name: 'Ocean Workflow Package', extensions: ['zip'] }])
    // 未传 defaultFileName 时回落 workflow.zip
    expect(en.defaultPath).toBe(path.join('/downloads', 'workflow.zip'))
  })

  it('export save dialog 无 downloadsDir 时不带 defaultPath', () => {
    const opts = dialogOptions.buildExportWorkflowDialogOptions('en-US', { defaultFileName: 'a.zip' })
    expect(opts.defaultPath).toBeUndefined()
  })

  it('import open dialog 的 title/filter 随语言切换', () => {
    const en = dialogOptions.buildImportWorkflowDialogOptions('en-US')
    expect(en.title).toBe('Import Workflow')
    expect(en.buttonLabel).toBe('Import')
    expect(en.properties).toEqual(['openFile'])
    expect(en.filters).toEqual([{ name: 'Ocean Workflow Package', extensions: ['zip'] }])

    const zh = dialogOptions.buildImportWorkflowDialogOptions('zh-CN')
    expect(zh.title).toBe('导入工作流')
    expect(zh.filters).toEqual([{ name: 'Ocean 工作流包', extensions: ['zip'] }])
  })

  it('缺失/非法语言回落 zh-CN', () => {
    expect(dialogOptions.buildOpenFolderDialogOptions(undefined).title).toBe('选择项目文件夹')
    expect(dialogOptions.buildOpenFolderDialogOptions('fr').title).toBe('选择项目文件夹')
  })
})
