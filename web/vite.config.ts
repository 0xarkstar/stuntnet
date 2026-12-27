import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import { readWorld } from '../core/world.ts'
import { versions } from './src/versions.ts'
import { start } from './src/start.ts'

// The landing page can paint without waiting for the worker or a public RPC.
export default defineConfig(async () => {
  const saved = readFileSync(new URL('./src/saved.stuntnet', import.meta.url), 'utf8')
  const { world } = await readWorld(saved, { network: 'mainnet' })
  if (!world.report) throw Error('Missing saved run')
  return {
    base: '/stuntnet/',
    define: { __START__: JSON.stringify(start(world.report, world.initial, versions(world.report.steps))) },
    worker: { format: 'es' as const },
    build: { target: 'es2023', chunkSizeWarningLimit: 2000 }
  }
})
