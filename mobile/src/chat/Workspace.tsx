import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { ArrowDown, ArrowUp, BookOpen, CalendarDays, ChevronDown, Code2, FileText, Menu as MenuIcon, Minus, Paperclip, PenLine, Plus, RotateCcw, Settings2, Sigma, Sparkles, Square, ThumbsDown, ThumbsUp, X } from 'lucide-react'
import { CopyButton, Markdown } from './Markdown'
import { streamChat } from './chatService'
import { History } from './History'
import { Settings, names } from './Settings'
import { CHAT_STORAGE_KEY, keyFor, useChat } from './store'
import { type Attachment, type Message, type Provider, id } from './types'
import { syncStatusBar, tauri, touch, useNativeEvents, windowAction } from './platform'

import { currentConnection, setTimetableConnection } from './timetableConnection'

export { CHAT_STORAGE_KEY }
export interface CourseRow { time: string; name: string }
const prompts = [
  { name: '写代码', hint: '把想法变成一个示例', icon: Code2, text: '用 TypeScript 写一个学习任务清单，解释数据结构和测试方法。' },
  { name: '整理文档', hint: '提取要点与待办', icon: FileText, text: '帮我把文档整理成摘要、关键结论和待办清单。请先提示我上传文档或粘贴内容。' },
  { name: '推导公式', hint: '一步步看懂数学', icon: Sigma, text: '用 LaTeX 从定义推导等差数列前 n 项和，并用具体数字验算。' },
  { name: '创意写作', hint: '从空白页开始', icon: PenLine, text: '为一篇校园科幻短篇提供三个不同的开头，每个开头用两三句话。' },
]
const dayTitle = () => new Date().getHours() < 11 ? '早上好' : new Date().getHours() < 18 ? '下午好' : '晚上好'
const dateLabel = () => new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date())
type ModalKind = 'settings' | 'rename' | 'delete' | 'edit' | 'course'
interface ModalInfo { kind: ModalKind; id?: string; value?: string; provider?: Provider }

const MessageRow = memo(function MessageRow({ msg, busy, edit, retry, vote }: {
  msg: Message; busy?: boolean; edit: (msg: Message) => void; retry: (id: string) => void; vote: (key: string, value: 'up' | 'down') => void
}) {
  if (msg.role === 'user') return <article className="chat-message chat-user group" aria-label="你的消息">
    <div className="chat-bubble">{msg.text && <div>{msg.text}</div>}{msg.files?.map(f => <div className="chat-file" key={f.id}>
      {f.data ? <img alt={f.name} src={f.data} /> : <Paperclip size={16} />} <span>{f.name}</span>
    </div>)}</div>
    <div className="chat-actions">{msg.text && <CopyButton text={msg.text} />}
      <button className="chat-icon" title="编辑并重新发送" aria-label="编辑并重新发送" onClick={() => edit(msg)}><PenLine size={15}/></button></div>
  </article>
  return <article className="chat-message chat-assistant group" aria-label="AI 回复" aria-busy={busy || undefined}>
    <div className={'chat-avatar' + (busy ? ' is-generating' : '')}><Sparkles size={21}/></div>
    <div className="chat-answer">
      {msg.thinking && <details className="chat-thinking"><summary><ChevronDown size={15}/> 思考过程</summary><div>{msg.thinking}</div></details>}
      {busy && !msg.text ? <div className="chat-skeleton" role="status" aria-label="正在生成"><i/><i/><i/></div> : <Markdown text={msg.text} />}
      {msg.error && <p className="chat-error" role="alert">{msg.error}</p>}
      {!busy && <div className="chat-actions">
        {msg.text && <CopyButton text={msg.text} />}
        <button className="chat-icon" aria-label="重新生成" title="重新生成" onClick={() => retry(msg.id)}><RotateCcw size={15}/></button>
        <button className="chat-icon" aria-label="点赞" title="点赞" aria-pressed={msg.vote === 'up'} onClick={() => vote(msg.id, 'up')}><ThumbsUp size={15}/></button>
        <button className="chat-icon" aria-label="点踩" title="点踩" aria-pressed={msg.vote === 'down'} onClick={() => vote(msg.id, 'down')}><ThumbsDown size={15}/></button>
      </div>}
    </div>
  </article>
})
const asDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const fr = new FileReader()
  fr.onerror = () => reject(new Error('无法读取附件。'))
  fr.onload = () => resolve(String(fr.result))
  fr.readAsDataURL(file)
})

export function Workspace({ onCourse, readCourses, onTheme }: { onCourse?: () => void; readCourses?: () => Promise<CourseRow[]>; onTheme?: (theme: string) => void }) {
  const active = useChat(s => s.active)
  const session = useChat(s => s.sessions.find(item => item.id === s.active))
  const provider = useChat(s => s.provider)
  const theme = useChat(s => s.theme)
  const collapsed = useChat(s => s.collapsed)
  const storageError = useChat(s => s.storageError)
  const [drawer, setDrawer] = useState(false)
  const [modelMenu, setModelMenu] = useState(false)
  const [modal, setModal] = useState<ModalInfo | null>(null)
  const [modalText, setModalText] = useState('')
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState<Attachment[]>([])
  const [notice, setNotice] = useState('')
  const [live, setLive] = useState<{ chat: string; msg: Message } | null>(null)
  const [scrolled, setScrolled] = useState(false)
  const [courseRows, setCourseRows] = useState<CourseRow[] | null>(null)
  const [courseError, setCourseError] = useState('')
  const [servicePort, setServicePort] = useState(String(currentConnection().port))
  const [serviceToken, setServiceToken] = useState(currentConnection().token)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const flight = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const flags = useRef({ drawer, modelMenu, modal })
  flags.current = { drawer, modelMenu, modal }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; flight.current?.abort() } }, [])
  const open = useCallback((value: ModalInfo) => { setModal(value); setModalText(value.value ?? '') }, [])
  const make = useCallback(() => {
    flight.current?.abort(); useChat.getState().start(); setDraft(''); setFiles([]); setDrawer(false); setNotice(''); touch()
  }, [])
  const select = useCallback((key: string) => {
    useChat.getState().select(key); setDraft(''); setFiles([]); setDrawer(false); setNotice(''); touch()
  }, [])
  function toBottom(behavior: ScrollBehavior = 'auto') {
    const el = scroll.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior })
  }
  useLayoutEffect(() => { follow.current = true; setScrolled(false); toBottom() }, [active])
  useLayoutEffect(() => { if (follow.current) toBottom() }, [live, session?.messages])
  useLayoutEffect(() => {
    const node = input.current
    if (node) { node.style.height = 'auto'; node.style.height = Math.min(node.scrollHeight, 144) + 'px' }
  }, [draft])
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && mq.matches)
      root.current?.setAttribute('data-chat-theme', dark ? 'dark' : 'light')
      if (onTheme) onTheme(theme)
      syncStatusBar(dark)
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme, onTheme])
  useEffect(() => {
    function back() {
      const state = flags.current
      if (state.modal) setModal(null)
      else if (state.modelMenu) setModelMenu(false)
      else if (state.drawer) setDrawer(false)
      else if (flight.current) flight.current.abort()
      else return false
      return true
    }
    const removeNative = root.current ? useNativeEvents(root.current, back) : () => {}
    function key(event: KeyboardEvent) {
      if (root.current?.closest('[hidden]')) return
      if (event.key === 'Escape' && back()) event.preventDefault()
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
        if (event.key.toLowerCase() === 'n' && !flags.current.modal) { event.preventDefault(); make() }
        if (event.key.toLowerCase() === 'b' && !flags.current.modal) {
          event.preventDefault()
          if (matchMedia('(max-width: 767px)').matches) setDrawer(value => !value)
          else useChat.getState().toggle()
        }
      }
    }
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('keydown', key); removeNative() }
  }, [make])

  const generate = useCallback(async (chat: string, context: Message[]) => {
    if (flight.current) return
    const controller = new AbortController()
    flight.current = controller
    const store = useChat.getState()
    const reply: Message = { id: id(), role: 'assistant', text: '' }
    store.replace(chat, [...context, reply]); setLive({ chat, msg: reply }); touch()
    let next = reply
    let lastRefresh = performance.now()
    const { provider, endpoints } = store
    const config = { ...endpoints[provider], key: keyFor(provider) }
    const timeout = setTimeout(() => controller.abort('timeout'), 120000)
    try {
      for await (const delta of streamChat(config, context, controller.signal)) {
        next = { ...next, text: next.text + (delta.text ?? ''), thinking: (next.thinking ?? '') + (delta.thinking ?? '') }
        if (mounted.current && (performance.now() - lastRefresh >= 40 || next.text.length < 12)) {
          lastRefresh = performance.now()
          setLive({ chat, msg: next })
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) next = { ...next, error: error instanceof Error ? error.message : '生成失败，请重试。' }
      else if (controller.signal.reason === 'timeout') next = { ...next, error: '生成超时，请重试。' }
      else if (!next.text) next = { ...next, error: '已停止生成。' }
    } finally {
      clearTimeout(timeout)
      useChat.getState().patch(chat, reply.id, next)
      flight.current = null
      if (mounted.current) setLive(null)
    }
  }, [])
  const send = (text = draft, attachments = files) => {
    const clean = text.trim()
    if ((!clean && !attachments.length) || flight.current) return
    const store = useChat.getState()
    const chat = store.active ?? store.start()
    const history = useChat.getState().sessions.find(item => item.id === chat)?.messages ?? []
    const lost = attachments.some(file => file.data === undefined && file.text === undefined)
    if (lost) { setNotice('此附件只保留了名称，请重新选择文件。'); return }
    setDraft(''); setFiles([]); setNotice(''); follow.current = true
    void generate(chat, [...history, { id: id(), role: 'user', text: clean, files: attachments }])
  }
  const retry = useCallback((key: string) => {
    const state = useChat.getState()
    const chat = state.sessions.find(s => s.id === state.active)
    if (!chat || flight.current) return
    const position = chat.messages.findIndex(m => m.id === key)
    if (position > 0) void generate(chat.id, chat.messages.slice(0, position))
  }, [generate])
  const edit = useCallback((msg: Message) => { if (!flight.current) open({ kind: 'edit', id: msg.id, value: msg.text }) }, [open])
  const vote = useCallback((key: string, value: 'up' | 'down') => {
    const state = useChat.getState()
    if (!state.active) return
    const previous = state.sessions.find(c => c.id === state.active)?.messages.find(m => m.id === key)?.vote
    state.patch(state.active, key, { vote: previous === value ? undefined : value })
  }, [])
  async function addFiles(selected: File[]) {
    setNotice('')
    const next: Attachment[] = []
    for (const file of selected) {
      if (files.length + next.length >= 4) { setNotice('一次最多添加 4 个附件。'); break }
      try {
        const info = { id: id(), name: file.name, mime: file.type, size: file.size }
        if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
          if (file.size > 4_000_000) throw new Error('图片最大支持 4 MB。')
          next.push({ ...info, data: await asDataUrl(file) })
        } else if (file.type.startsWith('text/') || /\.(txt|md|csv|json|py|ts|js|html)$/i.test(file.name)) {
          if (file.size > 128_000) throw new Error('文本附件最大支持 128 KB。')
          next.push({ ...info, text: await file.text() })
        } else throw new Error('请选择图片或纯文本文件。')
      } catch (error) { setNotice(error instanceof Error ? error.message : '读取附件失败。') }
    }
    setFiles(items => [...items, ...next].slice(0, 4))
  }
  function refreshCourses() {
    if (!readCourses) return
    setCourseRows(null); setCourseError('')
    void readCourses().then(setCourseRows, error => {
      setCourseRows([])
      setCourseError(typeof error === 'string' ? error : '读取本机课表失败。')
    })
  }
  function showCourses() {
    setDrawer(false)
    if (onCourse) { onCourse(); return }
    if (readCourses) {
      open({ kind: 'course' }); refreshCourses()
    }
  }
  const historyProps = {
    make, select, settings: () => { setDrawer(false); open({ kind: 'settings' }) },
    course: onCourse || readCourses ? showCourses : undefined,
    onRename: (key: string, value: string) => { setDrawer(false); open({ kind: 'rename', id: key, value }) },
    onDelete: (key: string, value: string) => { setDrawer(false); open({ kind: 'delete', id: key, value }) },
  }
  const canSend = !!draft.trim() || files.length > 0
  const headerModel = useChat(s => s.endpoints[s.provider].model)
  const modalTitles = { rename: '重命名对话', delete: '删除对话', edit: '编辑消息', settings: '设置', course: '今天的课表' }
  return <div className="chat-root" ref={root}>
    {tauri && <div className="chat-titlebar" data-tauri-drag-region>
      <span data-tauri-drag-region><Sparkles size={13}/> 学习工作台</span>
      <div><button aria-label="最小化" onClick={() => windowAction('minimize')}><Minus size={15}/></button>
      <button aria-label="最大化或还原" onClick={() => windowAction('toggleMaximize')}><Square size={12}/></button>
      <button aria-label="关闭窗口" onClick={() => windowAction('close')}><X size={17}/></button></div>
    </div>}
    <div className="chat-layout">
      <aside aria-label="对话历史" className={'chat-sidebar' + (collapsed ? ' chat-sidebar-small' : '')}><History {...historyProps} collapsed={collapsed} /></aside>
      <div className="chat-main">
        <header className="chat-top">
          <button className="chat-icon chat-mobile" aria-label="打开历史" onClick={() => { setDrawer(true); touch() }}><MenuIcon size={21}/></button>
          <Menu.Root open={modelMenu} onOpenChange={setModelMenu}>
            <Menu.Trigger asChild><button className="chat-model" aria-label="选择模型"><span>{headerModel || names[provider]}</span><ChevronDown size={14}/></button></Menu.Trigger>
            <Menu.Portal container={root.current}><Menu.Content className="chat-menu" sideOffset={7} align="start">
              {(Object.keys(names) as Provider[]).map(item => <Menu.Item key={item} className="chat-menu-item" onSelect={() => {
                const state = useChat.getState()
                if (item !== 'mock' && !keyFor(item)) { open({ kind: 'settings', provider: item }) }
                else state.configure({ ...state.endpoints[item], key: '' })
              }}>{names[item]}{provider === item ? ' ✓' : ''}</Menu.Item>)}
            </Menu.Content></Menu.Portal>
          </Menu.Root>
          <div className="chat-top-right">
            {(onCourse || readCourses) && <button className="chat-icon chat-top-course" title="我的课表" aria-label="我的课表" onClick={showCourses}><BookOpen size={19}/></button>}
            <button className="chat-icon chat-mobile" title="新建对话" aria-label="新建对话" onClick={make}><Plus size={22}/></button>
            <button className="chat-icon chat-desktop" title="设置" aria-label="设置" onClick={() => open({ kind: 'settings' })}><Settings2 size={19}/></button>
          </div>
        </header>
        <div className="chat-scroll" ref={scroll} onScroll={() => {
          const el = scroll.current
          if (!el) return
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 60
          setScrolled(!follow.current)
        }} onWheel={event => { if (event.deltaY < 0) follow.current = false }}>
          {!session?.messages.length ? <div className="chat-welcome">
            <div className="chat-welcome-star"><Sparkles size={32} strokeWidth={1.6}/></div>
            <p className="chat-date"><CalendarDays size={14}/>{dateLabel()}</p>
            <h1>{dayTitle()}，今天想学什么？</h1>
            <p>问一道题，拆解一个想法，或把课程资料变成行动清单。</p>
            <div className="chat-prompts">{prompts.map(({ icon: Icon, name, hint, text }, index) =>
              <button key={name} onClick={() => send(text, [])}><span className={'chat-prompt-icon tone-' + index}><Icon size={20}/></span>
                <span className="chat-prompt-text"><strong>{name}</strong><small>{hint}</small></span><ArrowUp className="chat-prompt-arrow" size={16}/></button>
            )}</div>
          </div> : <div className="chat-thread">{session.messages.map(msg => {
            const current = live?.chat === session.id && live.msg.id === msg.id
            return <MessageRow key={msg.id} msg={current ? live.msg : msg} busy={current} edit={edit} retry={retry} vote={vote}/>
          })}</div>}
        </div>
        <div className="chat-bottom">
          {scrolled && <button className="chat-to-bottom chat-icon" title="回到底部" aria-label="回到底部" onClick={() => { follow.current = true; toBottom(matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth') }}><ArrowDown size={20}/></button>}
          <form className="chat-composer" onSubmit={event => { event.preventDefault(); send() }}>
            {files.length > 0 && <div className="chat-attachments">{files.map(file => <div className="chat-file" key={file.id}>
              {file.data ? <img src={file.data} alt="" /> : <Paperclip size={15}/>}<span>{file.name}</span>
              <button type="button" className="chat-icon" aria-label={'移除 ' + file.name} onClick={() => setFiles(items => items.filter(f => f.id !== file.id))}><X size={15}/></button>
            </div>)}</div>}
            <textarea ref={input} value={draft} rows={1} placeholder="输入你的问题" aria-label="输入你的问题" onChange={e => setDraft(e.target.value)} onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && matchMedia('(min-width: 768px)').matches) {
                e.preventDefault(); send()
              }
            }}/>
            <div className="chat-composer-tools">
              <input ref={picker} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,text/*,.json,.md,.csv,.py,.ts,.js" hidden onChange={e => { void addFiles(Array.from(e.currentTarget.files ?? [])); e.currentTarget.value = '' }}/>
              <button aria-label="添加图片或文本附件" title="添加附件" type="button" className="chat-icon" onClick={() => picker.current?.click()}><Paperclip size={20}/></button>
              {live ? <button type="button" aria-label="停止生成" title="停止生成" className="chat-send" onClick={() => flight.current?.abort()}><Square size={16} fill="currentColor"/></button>
                : <button type="submit" aria-label="发送" title="发送" className="chat-send" disabled={!canSend}><ArrowUp size={21}/></button>}
            </div>
          </form>
          {notice && <p className="chat-composer-note" role="alert">{notice}</p>}
          {storageError && <p className="chat-composer-note" role="alert">本机存储已满或不可用，新消息可能无法保存。</p>}
          <p className="chat-footer-note">{provider === 'mock' ? '本地演示 · 消息仅保存在这台设备' : 'AI 回复可能有误，请核对关键信息。'}</p>
        </div>
      </div>
    </div>
    <Dialog.Root open={drawer} onOpenChange={setDrawer}>
      <Dialog.Portal container={root.current}><Dialog.Overlay className="chat-overlay"/><Dialog.Content className="chat-drawer">
        <Dialog.Title className="chat-sr">对话历史</Dialog.Title><Dialog.Description className="chat-sr">查找和管理已保存的对话</Dialog.Description>
        <History {...historyProps} mobile />
      </Dialog.Content></Dialog.Portal>
    </Dialog.Root>
    <Dialog.Root open={!!modal} onOpenChange={value => { if (!value) setModal(null) }}>
      {modal && <Dialog.Portal container={root.current}><Dialog.Overlay className="chat-overlay"/>
        <Dialog.Content className="chat-modal">
          <div className="chat-modal-head"><Dialog.Title>{modalTitles[modal.kind]}</Dialog.Title><Dialog.Close asChild><button className="chat-icon" aria-label="关闭"><X size={21}/></button></Dialog.Close></div>
          <Dialog.Description className="chat-sr">{modalTitles[modal.kind]}</Dialog.Description>
          {modal.kind === 'settings' ? <Settings initial={modal.provider} close={() => setModal(null)} /> : modal.kind === 'course' ?
            <div className="chat-course-list">
              {courseError ? <p role="alert">{courseError}</p> : courseRows === null ? '正在读取本机课表…' : !courseRows.length ? '今天没有可显示的本机课表记录。' : courseRows.map((c, i) => <p key={i}><span>{c.time}</span> {c.name}</p>)}
              <form className="chat-settings" onSubmit={event => {
                event.preventDefault()
                setTimetableConnection(Number(servicePort), serviceToken); refreshCourses()
              }}>
                <label>本机控制台端口<input type="number" min="1" max="65535" required value={servicePort} onChange={event => setServicePort(event.target.value)} /></label>
                <label>控制台令牌<input type="password" autoComplete="off" value={serviceToken} onChange={event => setServiceToken(event.target.value)} placeholder="未设置令牌时留空" /></label>
                <button className="chat-primary" type="submit">读取课表</button>
              </form>
            </div> :
            <form className="chat-settings" onSubmit={event => {
              event.preventDefault()
              if (!modal.id) return
              const state = useChat.getState()
              if (modal.kind === 'delete') {
                if (state.active === modal.id) flight.current?.abort()
                state.remove(modal.id)
              }
              if (modal.kind === 'rename' && modalText.trim()) state.rename(modal.id, modalText.trim().slice(0, 80))
              if (modal.kind === 'edit' && session && modalText.trim() && !flight.current) {
                const position = session.messages.findIndex(m => m.id === modal.id)
                if (position >= 0) void generate(session.id, [...session.messages.slice(0, position), { ...session.messages[position], text: modalText.trim() }])
              }
              setModal(null)
            }}>
              {modal.kind === 'delete' ? <p>将从这台设备删除「{modal.value}」。</p> :
                <label>{modal.kind === 'rename' ? '新标题' : '消息内容'}<textarea autoFocus required rows={modal.kind === 'edit' ? 4 : 1} value={modalText} onChange={e => setModalText(e.target.value)} /></label>}
              <button className="chat-primary" type="submit">{modal.kind === 'delete' ? '删除对话' : modal.kind === 'edit' ? '重新发送' : '保存标题'}</button>
            </form>}
        </Dialog.Content></Dialog.Portal>}
    </Dialog.Root>
  </div>
}
