import { soroswap, usdc, xlm, type Session } from '@stuntnet/core'
import { holders, unit } from '../../shared/common.ts'

export interface Reading { price: bigint, ledger: number, at: number }

// Reuse only the quote's footprint. Each new copy reads the current values in one batch.
let quoteKeys: string[] = []

/** What the pool pays for one USDC, in stroops of XLM. */
export async function price(s: Session, as = holders[0]): Promise<Reading> {
  await s.getEntries(quoteKeys)
  const r = await s.preview({ as, contract: soroswap, fn: 'router_get_amounts_out', args: [unit, [usdc, xlm]] })
  if (!r.ok) throw Error(r.error)
  quoteKeys = Object.keys(r.readLedgers)
  return { price: (r.value as bigint[])[1], ledger: Math.max(...r.ledgers), at: Date.now() }
}
