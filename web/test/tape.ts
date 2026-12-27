import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { restore } from './recording.ts'
import { vi } from 'vitest'

/** Answer the public RPC from the state that web-render recorded. */
export async function replay() {
  const file = readFileSync(new URL('./state.json.gz', import.meta.url))
  const { head, entries } = JSON.parse(gunzipSync(file).toString())
  await restore(entries)
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    const { method, params } = JSON.parse(init.body as string)
    const found = (params.keys ?? []).map((k: string) => entries[k]).filter(Boolean)
    return Response.json({ jsonrpc: '2.0', id: 1, result: method === 'getLatestLedger' ? head : { entries: found, latestLedger: head.sequence } })
  })
}
