import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'
import { Keyboard } from '@capacitor/keyboard'
import { StatusBar, Style } from '@capacitor/status-bar'
import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { Browser } from '@capacitor/browser'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { openUrl } from '@tauri-apps/plugin-opener'

export const tauri = isTauri()
export const android = Capacitor.getPlatform() === 'android'
export function touch() {
  if (Capacitor.isNativePlatform()) void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {})
}
export async function openExternal(href: string) {
  if (!/^https?:\/\//i.test(href)) return
  try {
    if (tauri) await openUrl(href)
    else if (Capacitor.isNativePlatform()) await Browser.open({ url: href })
    else window.open(href, '_blank', 'noopener,noreferrer')
  } catch { /* System may reject a browser handoff. */ }
}
export function windowAction(action: 'minimize' | 'toggleMaximize' | 'close') {
  if (tauri) void getCurrentWindow()[action]().catch(() => {})
}
export function syncStatusBar(dark: boolean) {
  if (!Capacitor.isNativePlatform()) return
  void StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => {})
  if (android) void StatusBar.setBackgroundColor({ color: dark ? '#131314' : '#F8FAFD' }).catch(() => {})
}
export function useNativeEvents(root: HTMLElement, onBack: () => boolean) {
  let disposed = false
  const cleanup: (() => void)[] = []
  const add = (task: Promise<{ remove(): Promise<void> }>) => {
    void task.then(listener => {
      if (disposed) void listener.remove()
      else cleanup.push(() => { void listener.remove() })
    }).catch(() => {})
  }
  if (Capacitor.isNativePlatform()) {
    add(Keyboard.addListener('keyboardWillShow', event => {
      root.classList.add('chat-keyboard')
      root.style.setProperty('--keyboard-height', event.keyboardHeight + 'px')
    }))
    add(Keyboard.addListener('keyboardDidShow', () => root.classList.add('chat-keyboard')))
    add(Keyboard.addListener('keyboardDidHide', () => {
      root.classList.remove('chat-keyboard')
      root.style.removeProperty('--keyboard-height')
    }))
  }
  if (android) add(App.addListener('backButton', () => { if (!onBack()) void App.minimizeApp() }))
  return () => { disposed = true; cleanup.forEach(fn => fn()) }
}
