import type { Ops } from './worker.ts'

interface Waiting { resolve: (v: any) => void, reject: (e: Error) => void, say?: (step: string) => void }
const waiting = new Map<number, Waiting>()
let worker: Worker | undefined
let next = 0

function start() {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  w.onmessage = ({ data: { id, value, error, name, step } }) => {
    const p = waiting.get(id)
    if (step) return p?.say?.(step)
    waiting.delete(id)
    if (error === undefined) p?.resolve(value)
    else p?.reject(Object.assign(Error(error), { name }))
  }
  w.onerror = () => {
    for (const p of waiting.values()) p.reject(Error('The copy could not start in this browser'))
    waiting.clear()
    worker = undefined
  }
  return w
}
export function run<K extends keyof Ops>(
  op: K, input?: Parameters<Ops[K]>[0], say?: (step: string) => void
): Promise<Awaited<ReturnType<Ops[K]>>> {
  worker ??= start()
  const id = next++
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject, say })
    worker!.postMessage({ id, op, input })
  })
}
