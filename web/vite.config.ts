import { defineConfig } from 'vite'

export default defineConfig({
  base: '/stuntnet/',
  worker: { format: 'es' },
  build: { target: 'es2023', chunkSizeWarningLimit: 2000 }
})
