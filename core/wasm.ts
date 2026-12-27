import type { EngineResult } from './types.ts'

let compiled: Promise<WebAssembly.Module> | undefined

async function load() {
  const url = new URL('../engine/stuntnet.wasm', import.meta.url)
  if (url.protocol === 'file:') {
    return WebAssembly.compile(await process.getBuiltinModule('fs').promises.readFile(url))
  }
  const response = await fetch(url)
  if (!response.ok) throw Error('Could not load Soroban host')
  return WebAssembly.compile(await response.arrayBuffer())
}

export function engine() {
  return compiled ??= load().catch(error => {
    compiled = undefined
    throw error
  })
}

// Each invocation gets its own memory, an empty environment and only stdio.
export async function invoke(input: unknown): Promise<EngineResult> {
  const module = await engine()
  const bytes = new TextEncoder().encode(JSON.stringify(input))
  let offset = 0, output = ''
  const decoder = new TextDecoder()
  const memory = () => (instance.exports.memory as WebAssembly.Memory).buffer
  function transfer(p: number, n: number, r: number, visit: (part: Uint8Array) => number) {
    const m = new DataView(memory())
    let size = 0
    for (let i = 0; i < n; i++, p += 8) {
      size += visit(new Uint8Array(m.buffer, m.getUint32(p, true), m.getUint32(p + 4, true)))
    }
    m.setUint32(r, size, true)
    return 0
  }
  const instance: WebAssembly.Instance = new WebAssembly.Instance(module, {
    wasi_snapshot_preview1: {
      environ_get: () => 0,
      environ_sizes_get(a: number, b: number) {
        const m = new DataView(memory())
        m.setUint32(a, 0, true)
        m.setUint32(b, 0, true)
        return 0
      },
      fd_read: (_fd: number, p: number, n: number, r: number) => transfer(p, n, r, buf => {
        const part = bytes.subarray(offset, offset + buf.length)
        buf.set(part)
        offset += part.length
        return part.length
      }),
      fd_write: (fd: number, p: number, n: number, r: number) => transfer(p, n, r, buf => {
        if (fd === 1) output += decoder.decode(buf, { stream: true })
        return buf.length
      }),
      proc_exit(status: number) { throw Error('Host exited with status ' + status) }
    }
  })
  const start = instance.exports._start as () => void
  start()
  const result = JSON.parse(output + decoder.decode())
  return { writes: {}, ttl: {}, events: [], diagnostics: [], auths: [], cpu: 0, memory: 0, ...result }
}
