import { hash, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { usdc, type Session } from '@stuntnet/core'
import { balanceKeys, blnd, codeKey, dataKey, instance, issuerKey } from '../../shared/hints.ts'
import { holders, unit } from '../../shared/common.ts'

/** The pool that lost 717,518.92 USDC on 25 August 2026. */
const original = 'CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM'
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

function source(id: string) {
  const bytes = Uint8Array.from(id.match(/../g)!, b => parseInt(b, 16))
  return { key: codeKey(bytes), bytes }
}

const originalKeys = [instance(usdc), ...balanceKeys(usdc, original)]
export const replayKeys = [source(code.old).key, source(code.fixed).key, ...originalKeys, instance(blnd),
  ...[blnd, usdc].flatMap(token => [issuerKey(token), ...balanceKeys(token, as)])]

async function download(s: Session, id: string) {
  const { key, bytes } = source(id)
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
  // Each deployment has a new address, so these keys become known only now.
  const keys = ['AllTokenVec', 'TotalShares', 'AllRecordData'].map(k =>
    dataKey(pool, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(k)])))
  if (id === code.old) {
    const allowance = nativeToScVal({ from: as, spender: pool }, {
      type: { from: ['symbol', 'address'], spender: ['symbol', 'address'] }
    })
    keys.push(dataKey(usdc, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Allowance'), allowance]), xdr.ContractDataDurability.temporary))
  }
  await s.getEntries([...keys,
    ...balanceKeys(pool, as), ...balanceKeys(blnd, pool), ...balanceKeys(usdc, pool)
  ])
  const args = [as, [blnd, usdc], [8_000_000n, 2_000_000n], [reserves.blnd, reserves.usdc], 30_000n]
  const r = await s.call({ contract: pool, fn: 'init', args, as })
  if (!r.ok) throw Error(r.error)
  return pool
}

export async function readPool(s: Session) {
  await s.getEntries(originalKeys)
  const left = await s.preview({ contract: usdc, fn: 'balance', args: [original], as })
  if (!left.ok) throw Error(left.error)
  return { original: left.value as bigint, ledger: Math.max(...left.ledgers), at: Date.now() }
}

export async function stage(s: Session): Promise<Stage> {
  const reading = await readPool(s)
  const old = await open(s, code.old)
  const before = await books(s, old)
  const fixed = await open(s, code.fixed)
  // Discover any remaining reads without changing either pool or its undo history.
  await s.preview(swap(old))
  await s.preview(swap(fixed))
  return { old, fixed, before, ...reading }
}

/** One swap of USDC for USDC, and what the pool's own records say afterwards. */
function swap(pool: string) {
  return {
    contract: pool, fn: 'swap_exact_amount_in', args: [usdc, amountIn, usdc, 0n, 1000n * unit, as], as
  }
}

export async function same(s: Session, pool: string) {
  const r = await s.call(swap(pool))
  return { ok: r.ok, error: r.error, errorName: r.errorName, after: await books(s, pool) }
}
export type Same = Awaited<ReturnType<typeof same>>
