/** Validation messages safe to return to local RPC clients. */
export class InputError extends Error {}

export class RpcUnavailable extends Error {
  name = 'RpcUnavailable'
}

export class DeploymentError extends Error {
  constructor(message: string, readonly diagnostics: string[], readonly contract?: string,
    readonly errorContract?: string, readonly errorName?: string) {
    super(message)
  }
}

export type Network = 'mainnet' | 'testnet'
export interface Options {
  rpcUrls?: string[]
  signal?: AbortSignal
  network?: Network
  /** Local RPC network for deriving contract IDs. */
  passphrase?: string
}
export interface Call {
  contract: string
  fn: string
  args: readonly unknown[] | Record<string, unknown>
  as: string
}
export interface FunctionSpec {
  name: string
  inputs: { name: string, type: string }[]
  outputs: string[]
}
export interface BalanceChange {
  asset: string
  address: string
  before: bigint
  after: bigint
  delta: bigint
}
export interface Event {
  contract?: string
  topics: unknown[]
  data: unknown
  xdr: string
}
export type Pair = [entry: string, liveUntil: number | null]
export type State = Record<string, Pair | null>
export interface EngineResult {
  error?: string
  errorContract?: string
  errorName?: string
  ret?: string
  miss?: string[]
  writes: State
  ttl: Record<string, number>
  events: string[]
  diagnostics: string[]
  auths: string[]
  resources?: string
  restored?: number[]
  cpu: number
  memory: number
}
export interface CallResult {
  ok: boolean
  value: unknown
  error?: string
  errorContract?: string
  errorName?: string
  changes: BalanceChange[]
  entries: State
  ttl: Record<string, number>
  events: Event[]
  diagnostics: string[]
  auths: string[]
  cpu: number
  memory: number
  ms: number
  reads: number
  /** Final footprint by base64 LedgerKey. Local writes have no RPC ledger. */
  readLedgers: Record<string, number | null>
  ledgers: number[]
  mixed: boolean
}
export interface Ledger {
  /** Network ConfigSettingEntry XDR. Older offline snapshots use host defaults. */
  budget?: { compute: string, cpu: string, memory: string }
  network: string
  seq: number
  time: number
  protocol: number
  reserve: number
  max: number
  persistent: number
  temp: number
}
export type HistoryItem =
  | { kind: 'call', contract: string, fn: string, as: string, ret?: string }
  | { kind: 'deploy', contract: string, as: string }
  | { kind: 'override', asset: string, address: string, amount: bigint }
  | { kind: 'advance', seconds: number }
  | { kind: 'transaction' }
