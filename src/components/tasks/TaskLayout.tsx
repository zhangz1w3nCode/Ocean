import type { FC } from 'react'
import { SubPageFrame } from '../layout/SubPageFrame'
import { useAppStore } from '../../stores/appStore'
import { TaskSidebar } from './TaskSidebar'
import { TaskLibraryPage } from '../../pages/TaskLibraryPage'

export const TaskLayout: FC = () => {
  const { taskSubPage } = useAppStore()

  const renderContent = () => {
    switch (taskSubPage) {
      case 'library':
        return <TaskLibraryPage />
      default:
        return <TaskLibraryPage />
    }
  }

  return (
    <div className="h-full pl-4 pr-4 pt-4 pb-4">
      <div className="h-full bg-white rounded-2xl shadow-sm flex overflow-hidden">
        <TaskSidebar />
        <div className="flex-1 p-4 overflow-hidden">
          <SubPageFrame subPageKey={taskSubPage}>{renderContent()}</SubPageFrame>
        </div>
      </div>
    </div>
  )
}
