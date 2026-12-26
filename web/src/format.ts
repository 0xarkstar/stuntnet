import { unreachable } from './common.ts'

const group = (n: bigint) => n.toString().replace(/\B(?=(\d{3})+$)/g, ',')

/** Seven-decimal amount, cut (never rounded up) to `places`. */
export function amount(v: bigint, places = 2) {
  const rest = (v % 10_000_000n).toString().padStart(7, '0').slice(0, places)
  return group(v / 10_000_000n) + (places ? '.' + rest : '')
}
/** Two decimals for ordinary prices, all seven when two would hide the value. */
export const rate = (v: bigint) => amount(v, v >= 100_000n ? 2 : 7)
export const short = (address: string) => address.slice(0, 4) + '…' + address.slice(-4)
export const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19) + ' UTC'
export const ledger = (n: number) => n.toLocaleString('en-US')
export function trouble(e: unknown) {
  const message = e instanceof Error ? e.message : String(e)
  if (message === 'No large holder found') {
    return 'We checked two accounts. Neither can sell 100,000 USDC right now. Choose “Make the same swap” to try a pool with preset balances.'
  }
  if (unreachable(e)) {
    return message.includes('429') ? 'The public Stellar server is limiting requests. Wait a moment, then try again.'
      : 'The public Stellar server did not answer. Try again.'
  }
  return 'That did not work: ' + message
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
