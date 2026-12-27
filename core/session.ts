import { Address, Asset, contract as sdk, hash, Networks, Operation, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk'
import type { Call, CallResult, EngineResult, Event, HistoryItem, Ledger, Network, Options, State } from './types.ts'
import { DeploymentError, InputError, RpcUnavailable } from './types.ts'
import { type FetchState, base64, enc, pin, reader, stateReader } from './state.ts'
import { contractError, constructorFailure, convert, describe, loadSpec } from './spec.ts'
import { balanceChanges, override } from './balances.ts'
import { type Action, advanceClock, pack, unpack } from './world.ts'
import type { Report, TrialLog } from './report.ts'
import { invoke } from './wasm.ts'

// A price and a balance panel often open together. Share just the in-flight
// mainnet clock, protocol and settings reads, never the sessions or their state.
let opening: ReturnType<typeof pin> | undefined
export async function createSession(options: Options = {}) {
  const pending = Object.keys(options).length ? pin(options)
    : opening ??= pin(options).finally(() => { opening = undefined })
  const { ledger, fetchState } = await pending
  return new Session(options.network ?? 'mainnet', ledger, fetchState)
}

function source(as: string) {
  const addr = new Address(as).toScAddress()
  if (addr.type === 'scAddressTypeAccount') return enc(addr.accountId)
  // A transaction source must be an account. Contract auth is recorded by the host.
  if (addr.type === 'scAddressTypeContract') return enc(xdr.PublicKey.publicKeyTypeEd25519(new Uint8Array(32)))
  throw Error('Expected a G or C address')
}

function decodeEvent(raw: string): Event {
  const e = xdr.ContractEvent.fromXDR(raw, 'base64')
  return {
    contract: e.contractId ? StrKey.encodeContract(e.contractId.value) : undefined,
    topics: e.body.v0.topics.map(t => scValToNative(t)), data: scValToNative(e.body.v0.data), xdr: raw
  }
}

function footprint(result: EngineResult) {
  if (!result.resources) return []
  const fp = xdr.SorobanResources.fromXDR(result.resources, 'base64').footprint
  return [...fp.readOnly, ...fp.readWrite].map(enc)
}

interface Step extends Action {
  ledger: Ledger
  previous: State
}

export class Session {
  private base: State = {}
  private sources: Record<string, number> = {}
  private overlay: State = {}
  private steps: Step[] = []
  private pending: Promise<void> = Promise.resolve()

  constructor(readonly network: Network, private info: Ledger, private fetchState: FetchState,
    private singleLedger = false) {}
  get ledger() { return this.info.seq }
  get entryCount() { return Object.keys(this.sources).length }
  get ledgers() { return [...new Set(Object.values(this.sources))] }
  get protocol() { return this.info.protocol }
  get closeTime() { return this.info.time }
  get history() { return this.steps.map(s => ({ ...s.item })) }

  /** Reconstruct a step's balance changes from its saved writes and undo data. */
  balanceChangesAt(index: number) {
    const { writes, previous } = this.steps[index]
    const before: State = {}
    for (const key of Object.keys(writes)) {
      before[key] = Object.hasOwn(previous, key) ? previous[key] : this.base[key]
    }
    return balanceChanges(before, writes, this.network)
  }

  private log?: TrialLog
  get report(): Report | undefined {
    if (!this.log) return
    return structuredClone({ ...this.log, network: this.network, initial: this.steps[0]?.ledger ?? this.info,
      base: this.base, sources: this.sources })
  }

  exportWorld(report = this.log) {
    return this.serialize(() => pack({
      initial: this.steps[0]?.ledger ?? this.info, network: this.network,
      base: this.base, sources: this.sources, actions: this.steps, report
    }))
  }

  static async importWorld(encoded: string, options: Options = {}, shared?: FetchState) {
    const world = await unpack(encoded, options, shared)
    const { network, initial, base, sources, actions } = world
    const session = new Session(network, initial, shared ?? stateReader(reader(network, options.rpcUrls, options.signal)))
    session.log = world.report
    session.base = base
    session.sources = sources
    for (const { item, writes } of actions) {
      if (item.kind === 'advance') session.advance(item.seconds)
      else session.save(item, writes)
    }
    return session
  }

  private serialize<T>(fn: () => Promise<T>) {
    const task = this.pending.then(fn)
    this.pending = task.then(() => {}, () => {})
    return task
  }

  private async fetch(keys: string[], refresh = false) {
    for (let i = 0; i < keys.length; i += 200) {
      const batch = keys.slice(i, i + 200)
      const result = await this.fetchState(batch, refresh)
      Object.assign(this.base, result.base)
      for (const k of batch) this.sources[k] = 'sources' in result ? result.sources[k] : result.seq
    }
  }
  /** Re-read the same keys together, without local writes or changes to this session. */
  async reread() {
    const fresh = new Session(this.network, this.info, this.fetchState)
    await fresh.fetch(Object.keys(this.sources), true)
    return fresh
  }
  async getEntries(keys: string[]) {
    const unknown = [...new Set(keys)].filter(k => !Object.hasOwn(this.overlay, k) && !Object.hasOwn(this.base, k))
    await this.fetch(unknown)
    const entries: State = {}
    for (const k of keys) {
      const pair = Object.hasOwn(this.overlay, k) ? this.overlay[k] : this.base[k]
      entries[k] = pair && [...pair]
    }
    return entries
  }
  private specFor(id: string) { return loadSpec(id, keys => this.getEntries(keys)) }
  async spec(id: string) { return describe(await this.specFor(id)) }

  private async run(hf: string, as: string, initial = new Set(Object.keys(this.base)), overlay = this.overlay) {
    const src = source(as)
    // Discovery, preview and commit share a seed until the next saved step.
    const seed = base64(hash(this.info.network + ':' + this.steps.length))
    const discover = async (keys: string[], refresh = false) => {
      try {
        if (!refresh || !this.singleLedger) return await this.fetch(keys, refresh)
        // Verify cached inputs alongside new ones, without overwriting the
        // snapshot an earlier trial will need for replay.
        const joint = new Session(this.network, this.info, this.fetchState)
        await joint.fetch(keys, true)
        for (const key of keys) {
          // If a live entry moved, keep both its old bytes and its ledger.
          if (initial.has(key) && JSON.stringify(joint.base[key]) !== JSON.stringify(this.base[key])) continue
          this.base[key] = joint.base[key]
          this.sources[key] = joint.sources[key]
        }
      } catch (error) {
        // A retry must not inherit a partial footprint as established state.
        for (const key of Object.keys(this.base)) {
          if (initial.has(key)) continue
          delete this.base[key]
          delete this.sources[key]
        }
        throw error
      }
    }
    let fresh = false
    for (;;) {
      const r = await invoke({ ...this.info, src, hf, seed, base: this.base, overlay })
      if (r.miss?.length) {
        await discover(r.miss)
        fresh = false
        continue
      }
      // Keep established reads stable. Re-read the whole newly discovered set together.
      const added = Object.keys(this.base).filter(k => !initial.has(k))
      const keys = new Set(added)
      if (this.singleLedger) {
        for (const key of footprint(r)) if (!Object.hasOwn(overlay, key)) keys.add(key)
      }
      const mixed = this.singleLedger && new Set([...keys].map(k => this.sources[k])).size > 1
      if (!fresh && (added.length > 1 || (mixed && added.length > 0))) {
        await discover([...keys], true)
        fresh = true
        continue
      }
      if (r.error) {
        Object.assign(r, await contractError(r.error, r.diagnostics, { ...this.base, ...overlay }))
      }
      return r
    }
  }
  private save(item: HistoryItem, writes: State, ledger = this.info) {
    const previous: State = {}
    for (const k of Object.keys(writes)) {
      if (Object.hasOwn(this.overlay, k)) previous[k] = this.overlay[k]
    }
    this.steps.push({ item, writes, ledger: this.info, previous })
    Object.assign(this.overlay, writes)
    this.info = ledger
  }
  private changes(result: EngineResult, overlay = this.overlay) {
    const writes: State = {}
    for (const [k, pair] of Object.entries(result.writes)) {
      if (!pair) { writes[k] = null; continue }
      const entry = xdr.LedgerEntry.fromXDR(pair[0], 'base64')
      writes[k] = [enc(new xdr.LedgerEntry({ ...entry, lastModifiedLedgerSeq: this.ledger })), pair[1]]
    }
    const merged = { ...this.base, ...overlay, ...writes }
    for (const [k, live] of Object.entries(result.ttl)) {
      const pair = merged[k]
      if (pair) writes[k] = [pair[0], live]
    }
    return writes
  }
  execute(hf: string, as: string, commit: boolean) {
    return this.serialize(async () => {
      const result = await this.run(hf, as)
      if (commit && !result.error) this.save({ kind: 'transaction' }, this.changes(result))
      return result
    })
  }

  deploy({ wasm, as, constructorArgs = [], salt }: { wasm: Uint8Array, as: string, constructorArgs?: Call['args'], salt?: Uint8Array }) {
    return this.serialize(async () => {
      const args = Array.isArray(constructorArgs) && constructorArgs.every(xdr.ScVal.is)
        ? constructorArgs : convert(sdk.Spec.fromWasm(wasm), '__constructor', constructorArgs)
      const create = Operation.createCustomContract({
        address: new Address(as), wasmHash: hash(wasm), constructorArgs: args,
        salt: salt ?? crypto.getRandomValues(new Uint8Array(32))
      }).body
      if (create.type !== 'invokeHostFunction') throw Error('Expected contract creation')
      const upload = await this.run(enc(xdr.HostFunction.hostFunctionTypeUploadContractWasm(wasm)), as)
      if (upload.error) throw new DeploymentError(upload.error, upload.diagnostics)
      // The constructor sees the upload, but neither is visible until both succeed.
      const code = this.changes(upload)
      const staged = { ...this.overlay, ...code }
      const op = create.invokeHostFunctionOp.hostFunction
      if (op.type !== 'hostFunctionTypeCreateContractV2') throw Error('Expected contract creation')
      const result = await this.run(enc(op), as, undefined, staged)
      if (!result.ret) {
        const { id, error } = constructorFailure(result)
        const creating = id ? { id, executable: op.createContractV2.executable } : undefined
        const details = await contractError(error, result.diagnostics, { ...this.base, ...staged }, creating)
        const message = details?.errorName ? details.errorName + ' ' + error : error
        throw new DeploymentError(message, result.diagnostics, id, details?.errorContract, details?.errorName)
      }
      const contract = Address.fromScVal(xdr.ScVal.fromXDR(result.ret, 'base64')).toString()
      this.save({ kind: 'deploy', as, contract }, { ...code, ...this.changes(result, staged) })
      return contract
    })
  }

  call(input: Call) { return this.serialize(() => this.invokeCall(input, true)) }
  preview(input: Call) { return this.serialize(() => this.invokeCall(input, false)) }
  private async invokeCall({ contract, fn, args, as }: Call, commit: boolean): Promise<CallResult> {
    const start = performance.now()
    const initial = new Set(Object.keys(this.base))
    const out: CallResult = {
      ok: false, value: undefined, events: [], entries: {}, ttl: {}, auths: [], diagnostics: [],
      cpu: 0, memory: 0, ms: 0, changes: [], reads: 0, readLedgers: {}, ledgers: [], mixed: false
    }
    try {
      const vals = Array.isArray(args) && args.every(xdr.ScVal.is)
        ? args : convert(await this.specFor(contract), fn, args)
      const hf = xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({
        contractAddress: new Address(contract).toScAddress(), functionName: fn, args: vals
      }))
      const result = await this.run(enc(hf), as, initial)
      const { auths, diagnostics, cpu, memory, writes, ttl, resources, ret } = result
      Object.assign(out, { auths, diagnostics, cpu, memory, entries: writes, ttl })
      if (resources) {
        const keys = footprint(result)
        out.reads = keys.length
        for (const key of keys) {
          out.readLedgers[key] = Object.hasOwn(this.overlay, key) ? null : this.sources[key]
        }
      }
      if (!ret) {
        out.errorContract = result.errorContract
        out.errorName = result.errorName
        throw Error(result.error ?? 'Missing return value')
      }
      out.value = scValToNative(xdr.ScVal.fromXDR(ret, 'base64'))
      out.events = result.events.map(decodeEvent)
      out.changes = balanceChanges({ ...this.base, ...this.overlay }, writes, this.network)
      if (commit) this.save({ kind: 'call', contract, fn, as, ret }, this.changes(result))
      out.ok = true
    } catch (e) {
      if (e instanceof RpcUnavailable) throw e
      out.error = e instanceof Error ? e.message : 'Invocation failed'
    }
    out.ledgers = this.ledgers
    out.mixed = out.ledgers.length > 1
    out.ms = performance.now() - start
    return out
  }

  private asset(id: string) {
    if (id !== 'XLM' && id !== 'native') return id
    return Asset.native().contractId(this.network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET)
  }
  async balance(asset: string, address: string) {
    const args = [new Address(address).toScVal()]
    const out = await this.preview({ contract: this.asset(asset), fn: 'balance', args, as: address })
    if (!out.ok || typeof out.value !== 'bigint') throw Error(out.error ?? 'Invalid balance')
    return out.value
  }
  setBalance(asset: string, address: string, amount: bigint) {
    return this.serialize(async () => {
      const writes = await override(keys => this.getEntries(keys), this.info, this.asset(asset), address, amount)
      this.save({ kind: 'override', asset, address, amount }, writes)
    })
  }
  ttl(keys: string[], extendTo: number | 'restore', commit: boolean) {
    return this.serialize(async () => {
      const restore = extendTo === 'restore'
      if (!restore && (!Number.isInteger(extendTo) || extendTo < 0 || extendTo >= this.info.max)) {
        throw new InputError('Invalid extension')
      }
      const entries = await this.getEntries(keys)
      const writes: State = {}
      for (const [k, pair] of Object.entries(entries)) {
        const key = xdr.LedgerKey.fromXDR(k, 'base64')
        if (key.type !== 'contractData' && key.type !== 'contractCode') throw new InputError('Entry has no TTL')
        if (restore && key.type === 'contractData' &&
          key.contractData.durability === xdr.ContractDataDurability.temporary) {
          throw new InputError('Temporary entries cannot be restored')
        }
        if (!pair || pair[1] === null) throw new InputError('Entry unavailable')
        const expired = pair[1] < this.ledger
        if (expired !== restore) continue
        const live = this.ledger + (restore ? this.info.persistent - 1 : extendTo)
        if (live > pair[1]) writes[k] = [pair[0], live]
      }
      if (commit) this.save({ kind: 'transaction' }, writes)
    })
  }

  advance(seconds: number) {
    const clock = advanceClock(this.info, seconds)
    this.save({ kind: 'advance', seconds }, {}, { ...this.info, ...clock })
  }
  undo() {
    const last = this.steps.pop()
    if (last) {
      this.info = last.ledger
      for (const k of Object.keys(last.writes)) delete this.overlay[k]
      Object.assign(this.overlay, last.previous)
    }
  }
  reset() { while (this.steps.length) this.undo() }
}
