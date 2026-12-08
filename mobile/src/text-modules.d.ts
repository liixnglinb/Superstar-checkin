/**
 * 打包期把 .txt 当字符串内联（esbuild 默认 loader 就是 text），tsc 这边补一条
 * 通配环境声明，否则 `import src from './xxx.txt'` 会报 TS2307。
 * 只影响类型检查，不影响产物。
 */
declare module '*.txt' {
  const src: string
  export default src
}
