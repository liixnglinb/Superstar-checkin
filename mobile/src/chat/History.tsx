import { useState } from 'react'
import { BookOpen, History as HistoryIcon, MessageCircle, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Search, Settings2, Sparkles, Trash2 } from 'lucide-react'
import { useChat } from './store'

function period(ts: number) {
  const day = new Date(); day.setHours(0, 0, 0, 0)
  if (ts >= day.getTime()) return '今天'
  day.setDate(day.getDate() - 1)
  if (ts >= day.getTime()) return '昨天'
  day.setDate(day.getDate() - 5)
  return ts >= day.getTime() ? '7 天内' : '更早'
}
export function History({ make, select, settings, course, onRename, onDelete, mobile, collapsed }: {
  make: () => void; select: (key: string) => void; settings: () => void; course?: () => void
  onRename: (key: string, title: string) => void; onDelete: (key: string, title: string) => void
  mobile?: boolean; collapsed?: boolean
}) {
  const sessions = useChat(s => s.sessions)
  const active = useChat(s => s.active)
  const toggle = useChat(s => s.toggle)
  const [search, setSearch] = useState('')
  const needle = search.trim().toLowerCase()
  const shown = sessions.filter(s => s.messages.length && (!needle || s.title.toLowerCase().includes(needle) || s.messages.some(m => m.text.toLowerCase().includes(needle)))).sort((a, b) => b.updated - a.updated)
  return <div className={'chat-side-inner' + (collapsed ? ' is-collapsed' : '')}>
    <div className="chat-side-brand">
      {!collapsed && <div><Sparkles size={20} /><span>学习工作台</span></div>}
      {!mobile && <button className="chat-icon" title="切换历史侧栏" aria-label="切换历史侧栏" onClick={toggle}>{collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}</button>}
    </div>
    <button className="chat-new" onClick={make} title="新建对话"><Plus size={19} />{!collapsed && '新建对话'}</button>
    {!collapsed ? <>
      <label className="chat-search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索历史" aria-label="搜索历史" /></label>
      <div className="chat-history">
        {!shown.length && <p>{needle ? '没有匹配的对话' : '你的对话会保存在这里'}</p>}
        {['今天', '昨天', '7 天内', '更早'].map(group => {
          const list = shown.filter(item => period(item.updated) === group)
          return list.length ? <section key={group}><h3>{group}</h3>{list.map(item =>
            <div className={'chat-history-row group' + (active === item.id ? ' active' : '')} key={item.id}>
              <button className="chat-history-select" title={item.title} onClick={() => select(item.id)}><MessageCircle size={16}/><span>{item.title}</span></button>
              <div className="chat-history-actions">
                <button className="chat-icon" aria-label={'重命名 ' + item.title} onClick={() => onRename(item.id, item.title)}><Pencil size={14}/></button>
                <button className="chat-icon" aria-label={'删除 ' + item.title} onClick={() => onDelete(item.id, item.title)}><Trash2 size={14}/></button>
              </div>
            </div>)}</section> : null
        })}
      </div>
    </> : <button className="chat-icon" title="查看历史" aria-label="查看历史" onClick={toggle}><HistoryIcon size={19}/></button>}
    <div className="chat-side-footer">
      {course && <button className="chat-side-link" onClick={course} title="我的课表"><BookOpen size={19} />{!collapsed && '我的课表'}</button>}
      <button className="chat-side-link" onClick={settings} title="设置"><Settings2 size={19} />{!collapsed && '设置'}</button>
    </div>
  </div>
}
