import type { FC } from 'react'
import { lazy, Suspense } from 'react'
import type { MarkdownEditorProps } from './MarkdownEditor'

// CodeMirror（含 @uiw/codemirror-themes-all / lang-data）只在真正渲染编辑器时加载：
// 资产页本身不编辑正文，启动阶段不能为弹窗里的编辑器付出 1 MB+ 的解析成本。
const MarkdownEditorImpl = lazy(() =>
  import('./MarkdownEditor').then((m) => ({ default: m.MarkdownEditor })),
)

export const MarkdownEditor: FC<MarkdownEditorProps> = (props) => (
  <Suspense
    fallback={
      <div
        className={`w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-macos-text-tertiary ${props.fill ? 'flex-1 min-h-0' : ''}`}
        style={props.fill ? undefined : { minHeight: 96 }}
        aria-busy="true"
      >
        {props.placeholder || ''}
      </div>
    }
  >
    <MarkdownEditorImpl {...props} />
  </Suspense>
)
