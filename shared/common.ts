export { holders } from '../core/known.ts'
export const unit = 10_000_000n
/** Whether Stellar's public servers failed, rather than the call itself. */
export const unreachable = (e: unknown) => e instanceof Error && e.name === 'RpcUnavailable'

/** Browsers take longer links, but chat apps and mail cut them. */
export const longest = 30_000
