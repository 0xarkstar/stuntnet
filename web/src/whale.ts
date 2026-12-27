import { soroswap, usdc, xlm, type Session } from '@stuntnet/core'
import { holders, unit, unreachable } from './common.ts'

const enough = 100_000n * unit

export interface Reading { price: bigint, ledger: number, at: number }
export interface World { address: string, usdc: bigint, pool: string, poolUsdc: bigint, mainnet: Reading }
export interface Sale { sold: bigint, got: bigint, price: bigint }

async function ask(s: Session, as: string, fn: string, args: unknown[]) {
  const r = await s.preview({ as, contract: soroswap, fn, args })
  if (!r.ok) throw Error(r.error)
  return { value: r.value, ledger: Math.max(...r.ledgers), keys: Object.keys(r.readLedgers) }
}

// Reuse only the quote's footprint. Each new copy reads the current values in one batch.
let quoteKeys: string[] = []

/** What the pool pays for one USDC, in stroops of XLM. */
export async function price(s: Session, as = holders[0]): Promise<Reading> {
  await s.getEntries(quoteKeys)
  const { value, ledger, keys } = await ask(s, as, 'router_get_amounts_out', [unit, [usdc, xlm]])
  quoteKeys = keys
  return { price: (value as bigint[])[1], ledger, at: Date.now() }
}

function swap(s: Session, as: string, amount: bigint) {
  return {
    as, contract: soroswap, fn: 'swap_exact_tokens_for_tokens',
    args: [amount, 0n, [usdc, xlm], as, BigInt(s.closeTime + 3600)]
  }
}

export async function load(s: Session, candidates = holders): Promise<World> {
  for (const address of candidates) {
    const held = await s.balance(usdc, address).catch(e => {
      if (unreachable(e)) throw e
      return 0n
    })
    if (held < enough) continue
    // Run the sale once without keeping it, so the click finds everything loaded.
    // It fails for a holder whose balance is partly locked in open offers.
    const trial = await s.preview(swap(s, address, held))
    if (!trial.ok) continue
    const mainnet = await price(s, address)
    const pool = (await ask(s, address, 'router_pair_for', [usdc, xlm])).value as string
    return { address, usdc: held, pool, poolUsdc: await s.balance(usdc, pool), mainnet }
  }
  throw Error('No large holder found')
}

export async function sell(s: Session, address: string): Promise<Sale> {
  const sold = await s.balance(usdc, address)
  const r = await s.call(swap(s, address, sold))
  if (!r.ok) throw Error(r.error)
  return { sold, got: (r.value as bigint[])[1], price: (await price(s, address)).price }
}

export async function undo(s: Session, address: string) {
  s.undo()
  return { usdc: await s.balance(usdc, address), price: (await price(s, address)).price }
}
