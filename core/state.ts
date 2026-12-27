import { hash, Networks, xdr } from '@stellar/stellar-sdk'
import { z } from 'zod'
import { InputError, RpcUnavailable, type Ledger, type Network, type Options, type State } from './types.ts'

export const enc = (obj: { toXDR(format: 'base64'): string }) => obj.toXDR('base64')
export function base64(bytes: Uint8Array) {
  let data = ''
  for (let i = 0; i < bytes.length; i += 32768) {
    data += String.fromCharCode(...bytes.subarray(i, i + 32768))
  }
  return btoa(data)
}

const defaults = {
  mainnet: ['https://mainnet.sorobanrpc.com', 'https://rpc.lightsail.network/'],
  testnet: ['https://soroban-testnet.stellar.org']
}
const passphrases = { mainnet: Networks.PUBLIC, testnet: Networks.TESTNET }
const baseReserve = 5_000_000
const closeTime = z.union([z.string().regex(/^\d+$/).transform(Number), z.number()])
  .pipe(z.int().nonnegative().max(8_640_000_000_000))
const replies = {
  getLedgerEntries: z.object({ latestLedger: z.uint32(), entries: z.array(z.unknown()).nullish() }),
  getLatestLedger: z.object({ sequence: z.uint32(), closeTime }),
  getHealth: z.object({ status: z.literal('healthy'), latestLedger: z.uint32(), latestLedgerCloseTime: closeTime.optional() }),
  getNetwork: z.object({ passphrase: z.string(), protocolVersion: z.uint32() })
}
type Row = {
  key: string, xdr: string, extXdr?: string, lastModifiedLedgerSeq: number, liveUntilLedgerSeq?: number
}
type Method = keyof typeof replies
export function reader(network: Network, rpcUrls?: string[], signal?: AbortSignal) {
  const read = requests(network, rpcUrls, signal)
  return async (method: Method, params = {}) => (await read(method, params)).result
}
function requests(network: Network, rpcUrls = defaults[network], signal?: AbortSignal) {
  const urls = rpcUrls.slice(0, 2)
  if (!urls.length) throw Error('Missing RPC URL')
  return async (method: Method, params = {}) => {
    if (typeof method !== 'string' || !Object.hasOwn(replies, method)) throw Error('Read-only RPC')
    const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    const stop = new AbortController()
    const timeout = 6000
    const expires = Date.now() + timeout
    const signals = [stop.signal, AbortSignal.timeout(timeout)]
    if (signal) signals.push(signal)
    const deadline = AbortSignal.any(signals)
    let failure: unknown
    let legacy: { url: string, result: unknown } | undefined
    const retryAt = new Map<string, number>()
    function pause(ms: number) {
      return new Promise<undefined>(resolve => {
        const timer = setTimeout(() => resolve(undefined), ms)
        deadline.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined) }, { once: true })
      })
    }
    async function request(url: string) {
      const wait = (retryAt.get(url) ?? 0) - Date.now()
      if (wait > 0 && !deadline.aborted) await pause(wait)
      if (deadline.aborted) throw new RpcUnavailable('RPC timed out')
      let res: Response, body
      try {
        res = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: payload, signal: deadline
        })
        if (res.ok) body = await res.json()
      } catch (error) {
        failure = error instanceof SyntaxError ? Error('Invalid RPC response') : error
        return
      }
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        failure = Error(res.status === 429 ? 'RPC rate limit (429)' : 'RPC HTTP ' + res.status)
        const after = res.headers.get('Retry-After')
        if (after) {
          const at = /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after)
          if (!Number.isNaN(at)) retryAt.set(url, at)
        }
        return
      }
      if (!res.ok) throw Error('RPC HTTP ' + res.status)
      const valid = body?.jsonrpc === '2.0' && body.id === 1
      const { result, error } = body ?? {}
      if (valid && !result && Number.isInteger(error?.code) && typeof error.message === 'string') {
        failure = Error('RPC failed for ' + method)
        return
      }
      if (!valid || error !== undefined || !replies[method].safeParse(result).success) {
        failure = Error('Invalid RPC response')
        return
      }
      if (method === 'getNetwork' && result.passphrase !== passphrases[network]) {
        throw new InputError('RPC server ' + new URL(url, globalThis.location?.href).host + ' does not serve ' + network)
      }
      if (method === 'getHealth' && result.latestLedgerCloseTime === undefined) {
        // Prefer a complete health reply from the other provider over downloading a full ledger.
        legacy ??= { url, result }
        return
      }
      return { url, result }
    }

    async function attempt([primary, backup]: string[]) {
      const first = request(primary)
      if (!backup || deadline.aborted) return first
      // Give the preferred provider a head start. A slow reply can still win if the other fails.
      const reply = await Promise.race([first, pause(1000)])
      if (reply) return reply
      const second = request(backup)
      return await Promise.race([first, second]) ?? await first ?? await second
    }
    try {
      let reply = await attempt(urls) ?? legacy
      if (!reply && urls.length === 2 && !deadline.aborted) {
        // Retry once inside the original deadline, starting with the first available server.
        const earliest = Date.now() + 500
        const ready = (url: string) => Math.max(earliest, retryAt.get(url) ?? 0)
        const next = urls.filter(url => ready(url) < expires).sort((a, b) => ready(a) - ready(b))
        if (next.length) {
          await pause(ready(next[0]) - Date.now())
          reply = await attempt(next) ?? legacy
        }
      }
      if (!reply) throw new RpcUnavailable(failure instanceof Error ? failure.message : 'RPC unavailable', { cause: failure })
      if (reply.url !== urls[0]) urls.reverse()
      return reply
    } finally {
      stop.abort()
    }
  }
}
type Batch = { base: State, seq: number }
export type FetchState = (keys: string[], refresh?: boolean) => Promise<Batch | { base: State, sources: Record<string, number> }>
export function stateReader(call: ReturnType<typeof reader>) {
  return async (keys: string[]): Promise<Batch> => {
    const r = await call('getLedgerEntries', { keys })
    const base: State = Object.fromEntries(keys.map(k => [k, null]))
    for (const row of (r.entries ?? []) as Row[]) {
      if (!Object.hasOwn(base, row.key)) throw Error('Unexpected RPC key')
      const entry = new xdr.LedgerEntry({
        lastModifiedLedgerSeq: row.lastModifiedLedgerSeq,
        data: xdr.LedgerEntryData.fromXDR(row.xdr, 'base64'),
        ext: xdr.LedgerEntryExt.fromXDR(row.extXdr ?? 'AAAAAA==', 'base64')
      })
      base[row.key] = [enc(entry), row.liveUntilLedgerSeq ?? null]
    }
    return { base, seq: r.latestLedger }
  }
}
export function networkId(network: Network, passphrase?: string) {
  return base64(hash(passphrase ?? passphrases[network]))
}
export async function networkSettings(fetchState: FetchState) {
  const id = xdr.ConfigSettingId
  const keys = [
    id.configSettingStateArchival, id.configSettingContractComputeV0,
    id.configSettingContractCostParamsCpuInstructions, id.configSettingContractCostParamsMemoryBytes
  ].map(configSettingId => enc(xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId }))))
  const { base } = await fetchState(keys)
  const [archive, compute, cpu, memory] = keys.map(key => {
    const pair = base[key]
    const data = pair && xdr.LedgerEntry.fromXDR(pair[0], 'base64').data
    if (data?.type !== 'configSetting') throw Error('Missing network settings')
    return data.configSetting
  })
  if (archive.type !== 'configSettingStateArchival' || compute.type !== 'configSettingContractComputeV0' ||
    cpu.type !== 'configSettingContractCostParamsCpuInstructions' ||
    memory.type !== 'configSettingContractCostParamsMemoryBytes') throw Error('Invalid network settings')
  const a = archive.stateArchivalSettings
  return {
    max: a.maxEntryTtl, temp: a.minTemporaryTtl, persistent: a.minPersistentTtl,
    budget: { compute: enc(compute), cpu: enc(cpu), memory: enc(memory) }
  }
}
export async function pin({ network = 'mainnet', rpcUrls, passphrase, signal }: Options, shared?: FetchState) {
  const read = requests(network, rpcUrls, signal)
  const info = read('getNetwork')
  let otherNetwork: Promise<unknown> | undefined
  const call = async (method: Method, params = {}) => {
    const reply = await read(method, params)
    // A custom backup may serve a different network. Check it once if it supplies data.
    if (rpcUrls && reply.url !== (await info).url) {
      otherNetwork ??= reader(network, [reply.url], signal)('getNetwork')
      try { await otherNetwork } catch (error) { otherNetwork = undefined; throw error }
    }
    return reply.result
  }
  const fetchState = shared ?? stateReader(call)
  const [settings, health, { result }] = await Promise.all([networkSettings(fetchState), call('getHealth'), info])
  const head = health.latestLedgerCloseTime === undefined ? await call('getLatestLedger') : undefined
  const ledger: Ledger = {
    network: networkId(network, passphrase), protocol: result.protocolVersion,
    seq: head ? head.sequence : health.latestLedger,
    time: Number(head ? head.closeTime : health.latestLedgerCloseTime),
    reserve: head ? xdr.LedgerHeader.fromXDR(head.headerXdr, 'base64').baseReserve : baseReserve,
    ...settings
  }
  return { ledger, fetchState }
}
