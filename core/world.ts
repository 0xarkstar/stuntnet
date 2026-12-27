import { hash, StrKey, xdr } from '@stellar/stellar-sdk'
import { type FetchState, base64, enc, networkId, networkSettings, reader, stateReader } from './state.ts'
import { reportSchema, type TrialLog } from './report.ts'
import { InputError, type HistoryItem, type Ledger, type Network, type Options, type State } from './types.ts'

export interface Action {
  item: HistoryItem
  writes: State
}
interface World {
  network: Network
  initial: Ledger
  base: State
  sources: Record<string, number>
  actions: Action[]
  report?: TrialLog
}

function check(valid: unknown): asserts valid {
  if (!valid) throw Error('Invalid world')
}
function record(value: unknown, keys?: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
  if (keys) check(Object.keys(value).every(k => keys.includes(k)))
}
const uint = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 2 ** 32
const contract = (v: unknown): v is string => typeof v === 'string' && StrKey.isValidContract(v)
const address = (v: unknown): v is string => contract(v) || (typeof v === 'string' && StrKey.isValidEd25519PublicKey(v))

function checkLedger(seq: unknown, max = 1): asserts seq is number {
  if (!uint(seq) || seq + max > 2 ** 32) throw new InputError('Ledger number out of range')
}

function checkClock(time: unknown, seq: unknown, max: number) {
  // Close times are seconds. The browser displays them as JavaScript dates.
  if (typeof time !== 'number' || !Number.isInteger(time) || time < 0 || time > 8_640_000_000_000) {
    throw new InputError('Close time out of range')
  }
  checkLedger(seq, max)
  return { time, seq, max }
}

export function advanceClock({ time, seq, max }: Pick<Ledger, 'time' | 'seq' | 'max'>, seconds: number) {
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw new InputError('Invalid time increment')
  return checkClock(time + seconds, seq + Math.ceil(seconds / 5), max)
}

function history(value: unknown): HistoryItem {
  record(value)
  const { kind, as, fn, asset, amount, seconds } = value
  switch (kind) {
    case 'deploy':
      check(contract(value.contract) && address(as))
      return { kind, contract: value.contract, as }
    case 'call':
      check(contract(value.contract) && address(as) && typeof fn === 'string' && /^\w{1,32}$/.test(fn))
      // Earlier copies stored the writes but omitted the returned ScVal.
      if (value.ret !== undefined) {
        check(typeof value.ret === 'string' && enc(xdr.ScVal.fromXDR(value.ret, 'base64')) === value.ret)
      }
      return { kind, contract: value.contract, fn, as, ret: value.ret }
    case 'advance':
      if (typeof seconds !== 'number') throw new InputError('Invalid time increment')
      return { kind, seconds }
    case 'transaction': return { kind }
    case 'override':
      check(address(value.address) && (asset === 'XLM' || asset === 'native' || contract(asset)))
      check(typeof amount === 'string' && /^\d{1,39}$/.test(amount) && BigInt(amount) < 1n << 127n)
      return { kind, asset, address: value.address, amount: BigInt(amount) }
    default: throw Error('Invalid history')
  }
}

function entryKey(data: xdr.LedgerEntryData) {
  switch (data.type) {
    case 'account': return xdr.LedgerKey.account(new xdr.LedgerKeyAccount(data.account))
    case 'trustline': return xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine(data.trustLine))
    case 'contractData': return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData(data.contractData))
    case 'contractCode': return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode(data.contractCode))
    default: throw Error('Unsupported world entry')
  }
}

function replaceCode(entry: xdr.LedgerEntry, code: Uint8Array) {
  check(entry.data.type === 'contractCode')
  const data = xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({ ...entry.data.contractCode, code }))
  return enc(new xdr.LedgerEntry({ ...entry, data }))
}

// Keep the exact extension fields, cost inputs and TTL. Only the WASM bytes
// of upstream code are replaceable by content hash.
function strip(state: State, remote: Set<string>) {
  const result = { ...state }
  for (const [k, pair] of Object.entries(state)) {
    if (!pair || !remote.has(k)) continue
    result[k] = [replaceCode(xdr.LedgerEntry.fromXDR(pair[0], 'base64'), new Uint8Array()), pair[1]]
  }
  return result
}

const maxSize = 16 * 1024 * 1024
export async function pack(world: World) {
  const { base, actions } = world
  if (world.report) reportSchema.parse(world.report)
  const remote = new Set(Object.keys(base).filter(k => base[k] && xdr.LedgerKey.fromXDR(k, 'base64').type === 'contractCode'))
  // User uploads can coincide with a hash already available on the network.
  for (const { item, writes } of actions) {
    if (item.kind !== 'deploy') continue
    for (const pair of Object.values(writes)) {
      if (!pair) continue
      const data = xdr.LedgerEntry.fromXDR(pair[0], 'base64').data
      if (data.type !== 'contractData' || data.contractData.val.type !== 'scvContractInstance') continue
      const exec = data.contractData.val.instance.executable
      if (exec.type === 'contractExecutableWasm') {
        remote.delete(enc(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: exec.wasmHash }))))
      }
    }
  }
  const json = JSON.stringify({
    ...world, version: 1, base: strip(base, remote),
    // A shared world must never supply its own execution limits or cost model.
    initial: { ...world.initial, budget: world.initial.budget && true },
    actions: actions.map(({ item, writes }) => ({ item, writes: strip(writes, remote) }))
  }, (_, v) => typeof v === 'bigint' ? String(v) : v)
  const raw = new Blob([json])
  if (raw.size > maxSize) throw Error('World exceeds 16 MiB')
  const stream = raw.stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  return base64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function parse(encoded: string) {
  check(typeof encoded === 'string' && encoded.length <= 2 * maxSize && /^[\w-]+$/.test(encoded))
  const data = atob(encoded.replaceAll('-', '+').replaceAll('_', '/'))
  const compressed = new Blob([Uint8Array.from(data, c => c.charCodeAt(0))])
  const input = compressed.stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0, json = ''
  for (;;) {
    const { done, value } = await input.read()
    if (done) break
    size += value.length
    if (size > maxSize) {
      await input.cancel()
      throw Error('World exceeds 16 MiB')
    }
    json += decoder.decode(value, { stream: true })
  }
  return JSON.parse(json + decoder.decode())
}

// A visitor can read the saved trials before any RPC-dependent restoration.
export async function readWorld(encoded: string, options: Options) {
  const world = await parse(encoded)
  record(world)
  const { version, network, initial, base, sources, actions } = world
  check(version === 1 && (network === 'mainnet' || network === 'testnet'))
  check(!options.network || options.network === network)
  if (world.report !== undefined) world.report = reportSchema.parse(world.report)
  record(initial, ['network', 'seq', 'time', 'protocol', 'reserve', 'max', 'persistent', 'temp', 'budget'])
  check(initial.budget === undefined || initial.budget === true)
  check(initial.network === networkId(network, options.passphrase))
  const { seq, time, protocol, reserve, max, persistent, temp } = initial
  check(uint(protocol) && uint(reserve))
  check(uint(max) && uint(persistent) && uint(temp) && persistent > 0 && temp > 0)
  check(max >= Math.max(persistent, temp))
  let clock = checkClock(time, seq, max)
  record(sources)
  const needed = new Map<string, Array<{ pair: string[], entry: xdr.LedgerEntry }>>()
  function validate(state: unknown): asserts state is State {
    record(state)
    for (const [k, pair] of Object.entries(state)) {
      const key = xdr.LedgerKey.fromXDR(k, 'base64')
      check(enc(key) === k)
      if (pair === null) continue
      check(Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string')
      if (key.type === 'contractCode' || key.type === 'contractData') checkLedger(pair[1])
      else check(pair[1] === null)
      const entry = xdr.LedgerEntry.fromXDR(pair[0], 'base64')
      check(enc(entry) === pair[0] && enc(entryKey(entry.data)) === k)
      if (entry.data.type !== 'contractCode') continue
      const value = entry.data.contractCode
      if (value.code.length) {
        check(base64(hash(value.code)) === base64(value.hash.value))
      } else {
        if (!needed.has(k)) needed.set(k, [])
        needed.get(k)!.push({ pair, entry })
      }
    }
  }
  validate(base)
  check(Object.keys(sources).length === Object.keys(base).length)
  for (const k of Object.keys(base)) checkLedger(sources[k])
  check(Array.isArray(actions))
  for (const action of actions) {
    record(action)
    const item = history(action.item)
    action.item = item
    validate(action.writes)
    if (item.kind === 'advance') {
      check(!Object.keys(action.writes).length)
      clock = advanceClock(clock, item.seconds)
    }
  }
  return { world: world as unknown as World, needed }
}

export async function unpack(encoded: string, options: Options, shared?: FetchState): Promise<World> {
  const { world, needed } = await readWorld(encoded, options)
  const { network, initial } = world
  const fetchState = shared ?? stateReader(reader(network, options.rpcUrls, options.signal))
  if (initial.budget) initial.budget = (await networkSettings(fetchState)).budget
  const keys = [...needed.keys()]
  let restoredBytes = 0
  for (let i = 0; i < keys.length; i += 200) {
    const batch = keys.slice(i, i + 200)
    const response = await fetchState(batch)
    for (const k of batch) {
      const pair = response.base[k]
      if (!pair) throw Error('Contract code unavailable by hash')
      const d = xdr.LedgerEntry.fromXDR(pair[0], 'base64').data
      check(d.type === 'contractCode' && enc(entryKey(d)) === k)
      check(base64(hash(d.contractCode.code)) === base64(d.contractCode.hash.value))
      for (const { pair, entry } of needed.get(k)!) {
        restoredBytes += d.contractCode.code.length
        check(restoredBytes <= maxSize)
        pair[0] = replaceCode(entry, d.contractCode.code)
      }
    }
  }
  return world
}
