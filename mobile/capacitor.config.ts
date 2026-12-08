import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

const config: CapacitorConfig = {
  appId: 'com.liixnglinb.chaoxingcheckin',
  appName: '学习通自动签到',
  webDir: 'www',
  backgroundColor: '#FFFFFF',
  android: {
    allowMixedContent: false,
    // 全面屏：不要让 Capacitor 把 WebView 挤在系统栏之间（那样上下会各留一条窗口背景色白带）。
    // 内边距改由 SystemBarsPlugin 把真实系统栏高度写进 --safe-top / --safe-bottom。
    adjustMarginsForEdgeToEdge: 'disable',
    backgroundColor: '#FFFFFF',
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#FFFFFF',
    preferredContentMode: 'mobile',
    scrollEnabled: true,
  },
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
    StatusBar: {
      overlaysWebView: true,
      style: 'LIGHT',
      backgroundColor: '#FFFFFF',
    },
    Keyboard: {
      resize: KeyboardResize.Native,
      resizeOnFullScreen: true,
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_icon_config_sample',
      iconColor: '#4F46E5',
    },
  },
};

export default config;
