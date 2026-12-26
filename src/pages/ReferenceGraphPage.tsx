import type { FC } from 'react'
import { ReferenceGraphView } from '../components/reference'

export const ReferenceGraphPage: FC = () => (
  <div className="h-full pl-4 pr-4 pt-4 pb-4">
    <div className="h-full bg-white rounded-2xl shadow-sm overflow-hidden">
      <ReferenceGraphView />
    </div>
  </div>
)
