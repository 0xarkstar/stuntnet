import { hash, Networks, xdr } from '@stellar/stellar-sdk'
import { RpcUnavailable, type Ledger, type Network, type Options, type State } from './types.ts'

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
type Row = {
  key: string, xdr: string, extXdr?: string, lastModifiedLedgerSeq: number, liveUntilLedgerSeq?: number
}
export function reader(network: Network, rpcUrls = defaults[network]) {
  const urls = rpcUrls.slice(0, 2)
  if (!urls.length) throw Error('Missing RPC URL')
  return async (method: 'getLedgerEntries' | 'getLatestLedger', params = {}) => {
    if (!['getLedgerEntries', 'getLatestLedger'].includes(method)) throw Error('Read-only RPC')
    const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    let failure: unknown
    for (const url of urls) {
      let res: Response, text: string
      try {
        res = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: payload, signal: AbortSignal.timeout(30000)
        })
        text = res.ok ? await res.text() : ''
      } catch (error) {
        failure = error
        continue
      }
      if (res.status === 429 || res.status >= 500) {
        failure = Error(res.status === 429 ? 'RPC rate limit (429)' : 'RPC HTTP ' + res.status)
        continue
      }
      if (!res.ok) throw Error('RPC HTTP ' + res.status)
      const body = JSON.parse(text)
      if (!body.result) throw Error('RPC failed for ' + method)
      return body.result
    }
    throw new RpcUnavailable(failure instanceof Error ? failure.message : 'RPC unavailable', { cause: failure })
  }
}
export type FetchState = (keys: string[]) => Promise<{ base: State, seq: number }>
export function stateReader(call: ReturnType<typeof reader>): FetchState {
  return async keys => {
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
  return base64(hash(passphrase ?? (network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET)))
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
export async function pin({ network = 'mainnet', rpcUrls, passphrase }: Options) {
  const call = reader(network, rpcUrls)
  const fetchState = stateReader(call)
  const settings = await networkSettings(fetchState)
  const head = await call('getLatestLedger')
  const ledger: Ledger = {
    network: networkId(network, passphrase), protocol: head.protocolVersion, seq: head.sequence,
    time: Number(head.closeTime), reserve: xdr.LedgerHeader.fromXDR(head.headerXdr, 'base64').baseReserve,
    ...settings
  }
  return { ledger, fetchState }
}
