import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { defaults, defaultProvider } from './chatService'
import { id, type Config, type Conversation, type Message, type Provider, type Theme } from './types'
export const CHAT_STORAGE_KEY = 'superstar-chat-v1'

interface State {
  sessions: Conversation[]; active: string | null; theme: Theme; provider: Provider
  endpoints: Record<Provider, Omit<Config, 'key'>>; collapsed: boolean; storageError: boolean
  start(): string; select(id: string | null): void; rename(id: string, title: string): void
  remove(id: string): void; replace(id: string, messages: Message[]): void
  patch(id: string, messageId: string, fields: Partial<Message>): void
  configure(config: Config): void; setTheme(theme: Theme): void; toggle(): void
}
let diskFailure = false
const storage = {
  getItem: (key: string) => { try { return localStorage.getItem(key) } catch { return null } },
  setItem: (key: string, value: string) => {
    try { localStorage.setItem(key, value) } catch {
      if (!diskFailure) {
        diskFailure = true
        queueMicrotask(() => useChat.setState({ storageError: true }))
      }
    }
  },
  removeItem: (key: string) => { try { localStorage.removeItem(key) } catch { /* storage unavailable */ } },
}
export const useChat = create<State>()(persist((set) => ({
  sessions: [], active: null, theme: 'system', provider: defaultProvider, collapsed: false, storageError: false,
  endpoints: defaults,
  start: () => {
    const key = id()
    set(s => ({ active: key, sessions: [{ id: key, title: '新对话', updated: Date.now(), messages: [] }, ...s.sessions.filter(x => x.messages.length)] }))
    return key
  },
  select: active => set({ active }),
  rename: (key, title) => set(s => ({ sessions: s.sessions.map(c => c.id === key ? { ...c, title } : c) })),
  remove: key => set(s => ({ sessions: s.sessions.filter(c => c.id !== key), active: s.active === key ? null : s.active })),
  replace: (key, messages) => set(s => ({ sessions: s.sessions.map(c => c.id !== key ? c : {
    ...c, messages, updated: Date.now(),
    title: c.messages.length ? c.title : (messages[0]?.text.trim() || messages[0]?.files?.[0]?.name || '新对话').replace(/\s+/g, ' ').slice(0, 34),
  }) })),
  patch: (key, messageId, fields) => set(s => ({ sessions: s.sessions.map(c => c.id !== key ? c : {
    ...c, messages: c.messages.map(m => m.id === messageId ? { ...m, ...fields } : m),
  }) })),
  configure: ({ provider, base, model }) => set(s => ({ provider, endpoints: { ...s.endpoints, [provider]: { provider, base, model } } })),
  setTheme: theme => set({ theme }),
  toggle: () => set(s => ({ collapsed: !s.collapsed })),
}), {
  name: CHAT_STORAGE_KEY, version: 1, storage: createJSONStorage(() => storage),
  partialize: s => ({
    sessions: s.sessions.map(c => ({ ...c, messages: c.messages.map(m => ({
      ...m, files: m.files?.map(({ id, name, mime, size }) => ({ id, name, mime, size })),
    })) })),
    active: s.active, theme: s.theme, provider: s.provider, collapsed: s.collapsed, endpoints: s.endpoints,
  }),
}))
const credentials: Partial<Record<Provider, string>> = {}
export const keyFor = (provider: Provider) => credentials[provider] ?? ''
export const setKey = (provider: Provider, key: string) => { credentials[provider] = key }
