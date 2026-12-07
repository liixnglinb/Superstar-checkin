import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

const config: CapacitorConfig = {
  appId: 'com.liixnglinb.chaoxingcheckin',
  appName: '学习通自动签到',
  webDir: 'www',
  backgroundColor: '#F4F6FB',
  android: {
    allowMixedContent: false,
    adjustMarginsForEdgeToEdge: 'auto',
    backgroundColor: '#F4F6FB',
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#F4F6FB',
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
      backgroundColor: '#F4F6FB',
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
