import { spawnSync } from 'node:child_process'
import { createServer } from 'vite'
const result = spawnSync(process.execPath, ['scripts/build-web.mjs'], { stdio: 'inherit' })
if (result.status !== 0) process.exit(result.status ?? 1)
const server = await createServer({ root: 'www', server: { host: '127.0.0.1', port: 1420, strictPort: true } })
await server.listen()
server.printUrls()
