import { hash, xdr } from '@stellar/stellar-sdk'
import { usdc, type Session } from '@stuntnet/core'
import { holders, unit } from './common.ts'

/** The pool that lost 717,518.92 USDC on 25 August 2026. */
const original = 'CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM'
const blnd = 'CD25MNVTZDL4Y3XBCPCJXGXATV5WUHHOWMYFF4YBEGU5FCPGMYTVG5JY'
/** Comet is AGPL-3.0, so its code is read from the network and not kept here. */
const code = {
  old: '8abc28913035c07411ed5d134e6bfeab4723d97ddd4d1a22a0605d35c94d1a36',
  fixed: 'd735c3395f59510172cf5cf838823a1389b97cfec6bf24e580e9bd77d2b3e687'
}
const reserves = { blnd: 738_813_768_735_538n, usdc: 7_782_309_517_250n }
export const amountIn = 101_000n * unit
const as = holders[0]

export interface Books { records: bigint, held: bigint }
export interface Stage { old: string, fixed: string, before: Books, original: bigint, ledger: number, at: number }

async function download(s: Session, id: string) {
  const bytes = Uint8Array.from(id.match(/../g)!, b => parseInt(b, 16))
  const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: bytes })).toXDR('base64')
  const pair = (await s.getEntries([key]))[key]
  const data = pair && xdr.LedgerEntry.fromXDR(pair[0], 'base64').data
  if (data?.type !== 'contractCode') throw Error('The network no longer serves this version of the code')
  const wasm = data.contractCode.code
  if (hash(wasm).some((b, i) => b !== bytes[i])) throw Error('The network returned different code')
  return wasm
}

export async function books(s: Session, pool: string): Promise<Books> {
  const r = await s.preview({ contract: pool, fn: 'get_balance', args: [usdc], as })
  if (!r.ok) throw Error(r.error)
  return { records: r.value as bigint, held: await s.balance(usdc, pool) }
}

/** A new pool from the given code, filled with the reserves from before the incident. */
async function open(s: Session, id: string) {
  await s.setBalance(blnd, as, reserves.blnd)
  await s.setBalance(usdc, as, reserves.usdc + amountIn)
  const pool = await s.deploy({ wasm: await download(s, id), as })
  const args = [as, [blnd, usdc], [8_000_000n, 2_000_000n], [reserves.blnd, reserves.usdc], 30_000n]
  const r = await s.call({ contract: pool, fn: 'init', args, as })
  if (!r.ok) throw Error(r.error)
  return pool
}

export async function readPool(s: Session) {
  const left = await s.preview({ contract: usdc, fn: 'balance', args: [original], as })
  if (!left.ok) throw Error(left.error)
  return { original: left.value as bigint, ledger: Math.max(...left.ledgers), at: Date.now() }
}

export async function stage(s: Session): Promise<Stage> {
  const reading = await readPool(s)
  const old = await open(s, code.old)
  const before = await books(s, old)
  return { old, fixed: await open(s, code.fixed), before, ...reading }
}

/** One swap of USDC for USDC, and what the pool's own records say afterwards. */
export async function same(s: Session, pool: string) {
  const r = await s.call({
    contract: pool, fn: 'swap_exact_amount_in', args: [usdc, amountIn, usdc, 0n, 1000n * unit, as], as
  })
  return { ok: r.ok, error: r.error, errorName: r.errorName, after: await books(s, pool) }
}
export type Same = Awaited<ReturnType<typeof same>>
