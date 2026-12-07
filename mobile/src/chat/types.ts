export type Provider = 'mock' | 'openai' | 'gemini'
export interface Config { provider: Provider; base: string; model: string; key: string }
export interface Attachment { id: string; name: string; mime: string; data?: string; text?: string; size: number }
export interface Message {
  id: string; role: 'user' | 'assistant'; text: string; thinking?: string
  files?: Attachment[]; vote?: 'up' | 'down'; error?: string
}
export interface Conversation { id: string; title: string; updated: number; messages: Message[] }
export interface Delta { text?: string; thinking?: string }
export type Theme = 'light' | 'dark' | 'system'
export const id = () => crypto.randomUUID()
