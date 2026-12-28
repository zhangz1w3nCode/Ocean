// 原生动对话框参数构造（纯函数，便于单测且不依赖 electron）。
// launch.cjs 用它生成 showOpenDialog / showSaveDialog 的 title、buttonLabel、filters。
const path = require('path')
const { tMain } = require('./i18n.cjs')

const buildOpenFolderDialogOptions = (lang) => ({
  properties: ['openDirectory', 'createDirectory'],
  title: tMain('dialog.openProjectFolder.title', lang),
  buttonLabel: tMain('dialog.openProjectFolder.buttonLabel', lang),
})

const buildExportWorkflowDialogOptions = (lang, { defaultFileName, downloadsDir } = {}) => {
  const fileName = typeof defaultFileName === 'string' && defaultFileName.trim()
    ? defaultFileName.trim()
    : 'workflow.zip'
  const options = {
    title: tMain('dialog.exportWorkflow.title', lang),
    buttonLabel: tMain('dialog.exportWorkflow.buttonLabel', lang),
    filters: [{ name: tMain('dialog.exportWorkflow.filterName', lang), extensions: ['zip'] }],
  }
  if (downloadsDir) options.defaultPath = path.join(downloadsDir, fileName)
  return options
}

const buildImportWorkflowDialogOptions = (lang) => ({
  properties: ['openFile'],
  title: tMain('dialog.importWorkflow.title', lang),
  buttonLabel: tMain('dialog.importWorkflow.buttonLabel', lang),
  filters: [{ name: tMain('dialog.importWorkflow.filterName', lang), extensions: ['zip'] }],
})

module.exports = {
  buildOpenFolderDialogOptions,
  buildExportWorkflowDialogOptions,
  buildImportWorkflowDialogOptions,
}
