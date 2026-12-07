import { useState } from 'react'
import { keyFor, setKey, useChat } from './store'
import type { Provider, Theme } from './types'
export const names: Record<Provider, string> = { mock: '本地演示', openai: 'OpenAI 兼容', gemini: 'Gemini API' }

export function Settings({ close, initial }: { close(): void; initial?: Provider }) {
  const provider = useChat(s => s.provider)
  const endpoints = useChat(s => s.endpoints)
  const theme = useChat(s => s.theme)
  const setTheme = useChat(s => s.setTheme)
  const configure = useChat(s => s.configure)
  const [mode, setMode] = useState(initial ?? provider)
  const [draft, setDraft] = useState(endpoints)
  const [key, updateKey] = useState(keyFor(initial ?? provider))
  const change = (field: 'base' | 'model', value: string) => setDraft(prev => ({ ...prev, [mode]: { ...prev[mode], [field]: value } }))
  return <form className="chat-settings" onSubmit={event => {
    event.preventDefault()
    setKey(mode, key.trim()); configure({ ...draft[mode], key: '' }); close()
  }}>
    <label>外观<select value={theme} onChange={e => setTheme(e.target.value as Theme)}>
      <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
    </select></label>
    <label>模型服务<select value={mode} onChange={e => { const next = e.target.value as Provider; setMode(next); updateKey(keyFor(next)) }}>
      {Object.entries(names).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label>
    {mode !== 'mock' && <>
      <label>Base URL<input type="url" required value={draft[mode].base} onChange={e => change('base', e.target.value)} /></label>
      <label>模型名称<input required value={draft[mode].model} onChange={e => change('model', e.target.value)} /></label>
      <label>API 密钥<input type="password" autoComplete="off" value={key} onChange={e => updateKey(e.target.value)} placeholder="仅在本次运行中保留" /></label>
      <p>真实模式会把你发送的消息和附件交给此模型服务。可随时切回本地演示。</p>
    </>}
    <button type="submit" className="chat-primary">保存设置</button>
  </form>
}
