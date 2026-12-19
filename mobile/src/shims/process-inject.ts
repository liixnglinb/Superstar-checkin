/**
 * esbuild inject：给浏览器 bundle 提供全局 `process`。
 *
 * 有些 Node 兼容包（如 npm `util` 包的 deprecate/debuglog）在模块顶层直接读
 * `process.env.NODE_DEBUG`，却没有 `import ... from 'process'`——alias 换不掉
 * 这种裸引用，WebView 里 `process` 不存在，整个 bundle 会在加载时崩掉
 * （2026-12-06 实测：修完 im-listener 的 `global` 崩溃后，下一个崩溃点）。
 * esbuild 的 inject 会在引用了自由变量 `process` 的模块顶部自动注入
 * `import { process } from '<本文件>'`，不需要改任何依赖代码。
 *
 * 只在 build-web.mjs（浏览器打包）里用；Node 环境自带 process，不需要。
 */
import proc from './process'

export const process = proc
