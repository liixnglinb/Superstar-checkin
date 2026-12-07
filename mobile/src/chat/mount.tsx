import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { tauri } from './platform'
import { currentConnection } from './timetableConnection'
import { Workspace, type CourseRow } from './Workspace'

let mounted: Root | undefined
function readCourses() {
  return invoke<CourseRow[]>('read_timetable', { ...currentConnection(), weekday: new Date().getDay() })
}
export function mountWorkspace(onCourse: () => void, onTheme: (theme: string) => void) {
  const host = document.getElementById('chat-workspace')
  if (!host) return
  mounted ??= createRoot(host)
  mounted.render(<Workspace onCourse={tauri ? undefined : onCourse} readCourses={tauri ? readCourses : undefined} onTheme={onTheme} />)
}
