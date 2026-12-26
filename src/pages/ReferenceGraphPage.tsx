import type { FC } from 'react'
import { ReferenceGraphView } from '../components/reference'

export const ReferenceGraphPage: FC = () => (
  <div className="h-full pl-4 pr-4 pt-4 pb-4">
    <div className="h-full overflow-hidden rounded-macos-lg border border-macos-border bg-macos-card shadow-sm">
      <ReferenceGraphView />
    </div>
  </div>
)
