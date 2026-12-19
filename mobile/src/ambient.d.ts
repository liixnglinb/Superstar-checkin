/**
 * 根 node_modules 里部分依赖没有自带类型、且根目录 npm ci --omit=dev 时
 * 不装 @types/*，移动端 tsc 会报 TS7016。这里给它们补最简的环境声明
 * （仅供移动端 typecheck 用；打包走 esbuild，不依赖类型）。
 * 桌面端 typecheck 用根目录自己的 @types，不受影响。
 */
declare module 'tough-cookie'
declare module 'jsdom'
declare module 'crypto-js'
declare module 'pngjs'
declare module 'jpeg-js'
declare module 'jsqr'
declare module 'chalk'
