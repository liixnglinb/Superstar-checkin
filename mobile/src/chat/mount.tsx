import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { tauri } from './platform'
import { currentConnection } from './timetableConnection'
import type { CourseRow } from './Workspace'

let mounted: Root | undefined
function readCourses() {
  return invoke<CourseRow[]>('read_timetable', { ...currentConnection(), weekday: new Date().getDay() })
}
export async function mountWorkspace(onCourse: () => void, onTheme: (theme: string) => void) {
  const host = document.getElementById('chat-workspace')
  if (!host) return
  try {
    const { Workspace } = await import('./Workspace')
    mounted ??= createRoot(host)
    mounted.render(<Workspace onCourse={tauri ? undefined : onCourse} readCourses={tauri ? readCourses : undefined} onTheme={onTheme} />)
  } catch {
    const detail = document.createElement('div')
    detail.className = 'chat-startup-error'
    detail.setAttribute('role', 'alert')
    detail.textContent = '学习工作台加载失败，请重新打开应用。'
    host.replaceChildren(detail)
  }
}
