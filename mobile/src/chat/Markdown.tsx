import { memo, useState, type ComponentProps } from 'react'
import ReactMarkdown from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math'
import katex from 'rehype-katex'
import highlight from 'rehype-highlight'
import { Check, Copy } from 'lucide-react'
import { openExternal } from './platform'

export function CopyButton({ text, label = '复制全文' }: { text: string; label?: string }) {
  const [status, setStatus] = useState('')
  return <button type="button" className="chat-icon" aria-label={label} title={label} onClick={async () => {
    try { await navigator.clipboard.writeText(text); setStatus('已复制') }
    catch { setStatus('复制失败，请手动选择') }
    setTimeout(() => setStatus(''), 1800)
  }}>{status === '已复制' ? <Check size={15} /> : <Copy size={15} />}{status && <span role="status">{status}</span>}</button>
}
type MarkdownComponents = NonNullable<ComponentProps<typeof ReactMarkdown>['components']>
function collect(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collect).join('')
  if (node && typeof node === 'object' && 'props' in node) return collect((node.props as { children?: unknown }).children)
  return ''
}
const components: MarkdownComponents = {
  a: ({ href, children }) => href && /^https?:\/\//i.test(href)
    ? <a href={href} rel="noopener noreferrer" target="_blank" onClick={event => { event.preventDefault(); void openExternal(href) }}>{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => <span>{alt ? '[' + alt + ']' : '[图片链接]'}</span>,
  table: ({ children }) => <div className="chat-overflow overflow-x-auto" tabIndex={0} aria-label="可横向滚动的表格"><table>{children}</table></div>,
  pre: ({ children, node }) => {
    const code = node?.children.find(child => child.type === 'element')
    const classes = code?.type === 'element' && Array.isArray(code.properties.className) ? code.properties.className : []
    const lang = classes.find(name => typeof name === 'string' && name.startsWith('language-'))
    return <div className="chat-code"><div className="chat-code-title"><span>{typeof lang === 'string' ? lang.slice(9) : '代码'}</span><CopyButton text={collect(children).replace(/\n$/, '')} label="复制代码" /></div><pre>{children}</pre></div>
  },
  span: ({ className, children, ...rest }) => className?.split(' ').includes('katex-display')
    ? <span className={className + ' chat-overflow overflow-x-auto'} tabIndex={0} {...rest}>{children}</span>
    : <span className={className} {...rest}>{children}</span>,
}
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="chat-markdown"><ReactMarkdown remarkPlugins={[gfm, math]}
    rehypePlugins={[katex, [highlight, { detect: false, ignoreMissing: true }]]} components={components}>{text}</ReactMarkdown></div>
})
