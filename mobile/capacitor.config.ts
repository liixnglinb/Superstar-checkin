import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

const config: CapacitorConfig = {
  appId: 'com.liixnglinb.chaoxingcheckin',
  appName: '学习通签到助手',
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
      // 键盘弹起时不要让插件去改 WebView 的高度：WebView 一变矮，100dvh 跟着变，
      // 整个壳层重排（底栏跳到键盘上方、标题和卡片一起挤上去）——用户看到的就是「界面抖一下」，
      // 登录成功时输入框被移除而输入法还没收起，视口还会卡在键盘高度（重启才恢复）。
      // 改成输入法直接盖在页面上，弹层 / 对话框靠 --kb-inset 自己上移（见 app.ts 的 bindKeyboardInset）。
      resizeOnFullScreen: false,
    },
    LocalNotifications: {
      // 收到签到等通知的小图标：用 App 自己的单色图标（书 + 对勾），
      // 不再用插件自带的示例图标（ic_stat_icon_config_sample）
      smallIcon: 'ic_stat_notify',
      iconColor: '#4F46E5',
    },
  },
};

export default config;
