import type { CapacitorConfig } from '@capacitor/cli'
import { KeyboardResize } from '@capacitor/keyboard'

const config: CapacitorConfig = {
  // 注意：不能与桌面端 appId 完全一致。桌面 appId 是
  // com.liixnglinb.chaoxing-checkin（含连字符），但 Android 包名段只允许
  // [a-zA-Z][a-zA-Z0-9_]、Capacitor 也要求 appId 无连字符；
  // 且 Capacitor 两端共用一个 appId，所以移动端统一用去连字符版。
  appId: 'com.liixnglinb.chaoxingcheckin',
  appName: '学习通自动签到',
  webDir: 'www',
  backgroundColor: '#F8FAFD',
  android: {
    allowMixedContent: false,
    adjustMarginsForEdgeToEdge: 'auto',
  },
  ios: {
    contentInset: 'never',
  },
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
    StatusBar: { overlaysWebView: true, style: 'LIGHT', backgroundColor: '#F8FAFD' },
    Keyboard: { resize: KeyboardResize.Native, resizeOnFullScreen: true },
    LocalNotifications: {
      smallIcon: 'ic_stat_icon_config_sample',
    },
  },
}

export default config
