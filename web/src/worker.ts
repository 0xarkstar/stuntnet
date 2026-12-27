import { xdr } from '@stellar/stellar-sdk'
import { createSession, replay, RpcUnavailable, type Session, type State } from '@stuntnet/core'
import { base64, type FetchState } from '../../core/state.ts'
import sampleUrl from '../../examples/floor_swap/floor_swap.wasm?url'
import { copies } from '../../shared/copies.ts'
import { engine } from '../../core/wasm.ts'
import { readWorld } from '../../core/world.ts'
import saved from './saved.stuntnet?raw'
import recorded from './saved-entries.json'
import { quoteKeys } from '../../shared/hints.ts'
import { Bench, constructorFields, onMainnet, type Row } from '../../shared/bench.ts'
import { books, replayKeys, readPool, same, stage, type Stage } from './comet.ts'
import { publish, translate } from './testnet.ts'
import { versions } from './versions.ts'
import { price } from './price.ts'

const page = copies()
const setupTime = 14000
let sampleReads: FetchState | undefined
const benchReads: FetchState = (keys, refresh) => (sampleReads ?? page.entries)(keys, refresh)
let bench: Promise<Bench> | undefined
let comet: { session: Session, pools: Stage } | undefined

// Only the packaged run can use saved settings. Other copies can reuse
// bundled Wasm during import because unpack verifies it by hash.
async function restore(encoded: string) {
  let opening = true
  const b = await Bench.open(encoded, async (keys, refresh) => {
    if (!opening) return benchReads(keys, refresh)
    const entries = recorded as unknown as State
    if (encoded !== saved && !keys.every(k => entries[k] && xdr.LedgerKey.fromXDR(k, 'base64').type === 'contractCode')) {
      return benchReads(keys, refresh)
    }
    if (keys.some(k => !Object.hasOwn(entries, k))) throw Error('Missing saved entry')
    return { base: entries, seq: 0 }
  })
  opening = false
  return b
}

function open() {
  const opening = page.open([], benchReads).then(s => new Bench(s))
  bench = opening
  opening.catch(() => { if (bench === opening) bench = undefined })
  return opening
}
const copy = () => bench ?? open()

async function prepared(keys: string[]) {
  const s = await page.open(keys)
  await s.getEntries(keys)
  return s
}

type Say = (step: string) => void
const ops = {
  async warm() { await engine() },
  async previewWorld(encoded = saved) {
    const { world: { report, initial, sources, actions } } = await readWorld(encoded, { network: 'mainnet' })
    if (!report) return
    const last = actions.findLast(a => a.item.kind === 'deploy')?.item
    return { report, initial, files: versions(report.steps), ledgers: [...new Set(Object.values(sources))],
      contract: last?.kind === 'deploy' ? last.contract : undefined }
  },
  async repeat(encoded = saved, say: Say) {
    const report = (await restore(encoded)).session.report
    if (!report) throw Error('No trials to replay')
    await engine()
    await replay(report, result => say(JSON.stringify(result.same ? { same: true } : result)))
  },
  quote: async () => price(await prepared(quoteKeys)),
  /** A new session has no changes of ours, so this is mainnet as it is now. */
  mainnet: async () => price(await createSession()),
  original: async () => readPool(await createSession()),

  async comet(fresh = false) {
    // One budget for the entire replay setup, including discovery and fallback reads.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), setupTime)
    try {
      const source = fresh ? copies() : page
      const session = await source.open(replayKeys, source.until(controller.signal))
      comet = { session, pools: await stage(session) }
      return comet.pools
    } finally {
      clearTimeout(timer)
    }
  },
  async same(pool: 'old' | 'fixed') {
    if (!comet) throw Error('Not loaded')
    return same(comet.session, comet.pools[pool])
  },

  /** Take back the swap on the old pool. The fixed one refused, so it changed nothing. */
  async undoSame() {
    if (!comet) throw Error('Not loaded')
    comet.session.undo()
    return books(comet.session, comet.pools.old)
  },

  bench: async () => (await copy()).info,
  async openWorld(encoded = saved) {
    const b = await restore(encoded)
    const report = b.session.report
    const story = await b.story(!!report)
    const loaded = story.loaded
    const deployment = report?.steps.findLast(s => s.input.kind === 'deploy' &&
      s.outcome.status === 'accepted' && s.outcome.value === loaded?.address)?.input
    let typed: string[] = []
    if (loaded && deployment?.kind === 'deploy') {
      const wasm = await b.wasm(loaded.address)
      if (!wasm || base64(wasm) !== deployment.wasm) throw Error('Deployment file differs')
      const args = deployment.args
      typed = constructorFields(wasm).map(({ name, kind }, i) => {
        const value = Array.isArray(args) ? args[i] : args[name]
        return kind === 'json' ? JSON.stringify(value) : String(value ?? '')
      })
    }
    if (story.loaded && !story.loaded.fns.length) throw Error('This contract has no functions to call')
    bench = Promise.resolve(b)
    return { info: b.info, typed, ...story }
  },
  contract: async (address: string) => (await copy()).load(address),
  constructorFields: async (wasm: Uint8Array) => constructorFields(wasm),
  deploy: async ({ wasm, as, typed, name }: { wasm: Uint8Array, as: string, typed: string[], name: string }) =>
    (await copy()).deploy(wasm, as, typed, name),
  async sample() {
    const signal = AbortSignal.timeout(setupTime)
    sampleReads = page.until(signal)
    try {
      const [b, res] = await Promise.all([copy(), fetch(sampleUrl, { signal })])
      if (!res.ok) throw Error('The sample could not be loaded')
      const sample = await b.sample(new Uint8Array(await res.arrayBuffer()))
      return { ...sample, info: b.info }
    } catch (error) {
      if (signal.aborted) throw new RpcUnavailable('RPC timed out')
      throw error
    } finally {
      // The workbench survives a timeout, including when it came from a shared copy.
      sampleReads = undefined
    }
  },
  sampleRows: async ({ caller, pool }: { caller: string, pool: string }) => (await copy()).sampleRows(caller, pool),
  run: async ({ id, fn, typed, as }: { id: string, fn: string, typed: string[], as: string }) =>
    (await copy()).run(id, fn, typed, as),
  onMainnet: (rows: Row[]) => onMainnet(rows),
  undoStep: async () => (await copy()).undo(),
  reset: async () => (await copy()).reset(),
  share: async () => (await copy()).session.exportWorld(),

  /** Everything the testnet form needs: the file, its constructor and translated values. */
  async prepare({ id, typed, as }: { id: string, typed: string[], as: string }) {
    const wasm = await (await copy()).wasm(id)
    if (!wasm) throw Error('Assets are built into Stellar, so there is no file to deploy')
    const fields = constructorFields(wasm)
    return { wasm, fields, ...translate(fields.map((f, i) => typed[i] ?? f.value), as) }
  },
  publish: (input: Parameters<typeof publish>[0], say: Say) => publish(input, say)
}
export type Ops = typeof ops

self.onmessage = async ({ data: { id, op, input } }: MessageEvent<{ id: number, op: keyof Ops, input: never }>) => {
  try {
    const work = ops[op] as (input: never, say: Say) => Promise<unknown>
    self.postMessage({ id, value: await work(input, step => self.postMessage({ id, step })) })
  } catch (e) {
    // Cloning an error drops the name we use to tell an outage from a failed call.
    const { message, name } = e instanceof Error ? e : Error(String(e))
    self.postMessage({ id, error: message, name })
  }
}
