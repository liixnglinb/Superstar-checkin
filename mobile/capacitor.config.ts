import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

const config: CapacitorConfig = {
  appId: 'com.liixnglinb.chaoxingcheckin',
  appName: '学习通自动签到',
  webDir: 'www',
  backgroundColor: '#FFFFFF',
  android: {
    allowMixedContent: false,
    adjustMarginsForEdgeToEdge: 'auto',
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
