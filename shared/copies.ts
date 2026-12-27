import { Session, type State } from '@stuntnet/core'
import { pin, reader, stateReader, type FetchState } from '../core/state.ts'

// Share pending reads and about one ledger's worth of replies in this worker.
// Only keys actually requested by a session enter its base and exported world.
const lifetime = 5000
export function copies(singleLedger = false) {
  let opening: ReturnType<typeof pin> | undefined
  const read = stateReader(reader('mainnet'))
  const recent = new Map<string, ReturnType<typeof read>>()
  async function entries(keys: string[], refresh = false, fetchState = read) {
    function request(batch: string[]) {
      const pending = fetchState(batch)
      for (const key of batch) recent.set(key, pending)
      const clear = () => { for (const key of batch) if (recent.get(key) === pending) recent.delete(key) }
      pending.then(() => setTimeout(clear, lifetime), clear)
      return pending
    }
    const unique = [...new Set(keys)]
    const base: State = {}, sources: Record<string, number> = {}
    async function collect(batch: string[]) {
      const missing = batch.filter(k => refresh || !recent.has(k))
      if (missing.length) request(missing)
      const replies = await Promise.all(batch.map(k => recent.get(k)!))
      // A prefetch can overlap an older quote. Keep the whole batch on one ledger.
      const joint = replies.some(r => r.seq !== replies[0].seq) ? await request(batch) : undefined
      batch.forEach((k, i) => {
        const reply = joint ?? replies[i]
        base[k] = reply.base[k]
        sources[k] = reply.seq
      })
    }
    const batches = []
    for (let i = 0; i < unique.length; i += 200) batches.push(collect(unique.slice(i, i + 200)))
    await Promise.all(batches)
    return { base, sources }
  }
  function until(signal: AbortSignal): FetchState {
    const limited = stateReader(reader('mainnet', undefined, signal))
    return (keys, refresh) => entries(keys, refresh, limited)
  }
  async function open(hints: string[] = [], fetchState: FetchState = entries) {
    if (!opening) {
      opening = pin({}, entries)
      const clear = () => { opening = undefined }
      opening.then(() => setTimeout(clear, lifetime), clear)
    }
    const [{ ledger }] = await Promise.all([opening, fetchState(hints)])
    return new Session('mainnet', ledger, fetchState, singleLedger)
  }
  return { open, entries, until }
}
