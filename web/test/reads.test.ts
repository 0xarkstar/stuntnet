import { readFileSync } from 'node:fs'
import { xdr } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { blend, createSession, Session, soroswap, usdc, xlm } from '@stuntnet/core'
import { Bench, onMainnet } from '../../shared/bench.ts'
import { holders, unit } from '../../shared/common.ts'
import { copies } from '../../shared/copies.ts'
import { balanceKeys, instance, pool, quoteKeys, sampleKeys } from '../../shared/hints.ts'
import { replay } from './tape.ts'

const as = holders[0]
const swap = { as, contract: soroswap, fn: 'swap_exact_tokens_for_tokens',
  args: [100n * unit, 0n, [usdc, xlm], as, 9999999999n] }

beforeEach(replay)
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('reads the keys of one call at one ledger', async () => {
  const answer = fetch
  let seq = 100
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const reply = await (await answer(url, init)).json()
    if (reply.result.latestLedger) reply.result.latestLedger = seq
    if (JSON.parse(init!.body as string).params.keys?.includes(instance(pool))) seq = 101
    return Response.json(reply)
  })
  const r = await (await copies().open()).call(swap)
  expect([...new Set(Object.values(r.readLedgers))]).toEqual([101])
})

it('does not keep speculative keys when the joint read fails', async () => {
  const session = await copies().open()
  const answer = fetch
  let retry = false
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const keys = JSON.parse(init!.body as string).params.keys
    if (!retry && keys.includes(instance(pool)) && keys.includes(instance(usdc))) {
      return new Response(null, { status: 400 })
    }
    const reply = await (await answer(url, init)).json()
    reply.result.latestLedger = retry ? 101 : 100
    return Response.json(reply)
  })
  expect((await session.call(swap)).ok).toBe(false)
  retry = true
  expect((await session.call(swap)).ledgers).toEqual([101])
})

it.each(['buy', 'sell'])('matches unshared reads when another trader places a %s between reads', async side => {
  const trader = await createSession()
  const buy = side === 'buy'
  if (buy) await trader.setBalance(xlm, as, 30_000n * unit)
  const move = await trader.call({ ...swap, args: [(buy ? 20_000n : 5n) * unit, 0n,
    buy ? [xlm, usdc] : [usdc, xlm], as, 9999999999n] })
  expect(move.ok).toBe(true)
  const changed = new Map([instance(pool), ...balanceKeys(usdc, pool), ...balanceKeys(xlm, pool)].map(k =>
    [k, xdr.LedgerEntry.fromXDR(move.entries[k]![0], 'base64').data.toXDR('base64')]))
  const answer = fetch
  let reads = 0, after = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const reply = await (await answer(url, init)).json()
    if (reply.result.entries && ++reads > after) {
      reply.result.latestLedger++
      for (const row of reply.result.entries) row.xdr = changed.get(row.key) ?? row.xdr
    }
    return Response.json(reply)
  })

  const plain = await createSession()
  reads = 0
  const expected = await plain.call(swap)
  expect(expected.ok).toBe(true)
  const count = reads
  expect(count).toBeGreaterThan(1)
  // Include a move just before the joint read, after all discovery replies agreed.
  for (after = 1; after < count; after++) {
    const session = await copies().open()
    reads = 0
    const result = await session.call(swap)
    expect({ ...result, ms: 0 }).toEqual({ ...expected, ms: 0 })
  }

  const wasm = readFileSync(new URL('../../examples/floor_swap/floor_swap.wasm', import.meta.url))
  const sell = async (b: Bench) => {
    const { loaded } = await b.sample(wasm)
    const { text, rows } = await b.run(loaded.address, 'swap_with_floor', [as, String(100n * unit)], as)
    return { text, rows }
  }
  after = 0
  const reference = await sell(await Bench.open())
  expect(reference.text).toContain('Paid 100.00 USDC')
  const link = await (await createSession()).exportWorld()
  for (const shared of [false, true]) {
    const page = copies()
    const bench = shared ? await Bench.open(link, page.entries) : new Bench(await page.open())
    after = reads + 1
    await page.entries(quoteKeys)
    expect(await sell(bench)).toEqual(reference)
    bench.reset()
    expect(await sell(bench)).toEqual(reference)
  }
})

it('shares only recent mainnet reads and preserves the source of each key', async () => {
  vi.useFakeTimers()
  const answer = fetch
  let seq = 100
  const requests: string[][] = []
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const reply = await (await answer(url, init)).json()
    requests.push(JSON.parse(init!.body as string).params.keys ?? [])
    if (reply.result.entries) reply.result.latestLedger = ++seq
    return Response.json(reply)
  })
  const page = copies()
  const [a, b] = await Promise.all([page.open(), page.open()])
  const token = instance(usdc), other = instance(xlm)
  await Promise.all([a.getEntries([token]), b.getEntries([token, other])])
  const c = await page.open()
  await c.getEntries([other, token])
  const result = await c.preview({ contract: usdc, fn: 'symbol', args: [], as: holders[0] })
  expect(result.readLedgers[token]).toBe(104)
  expect(result.ledgers).toEqual([104])
  expect(requests.slice(3)).toEqual([[token], [other], [token, other]])
  expect(mock).toHaveBeenCalledTimes(6)
  await vi.advanceTimersByTimeAsync(6000)
  await (await page.open()).getEntries([token])
  expect(mock).toHaveBeenCalledTimes(10)
})

it('a missing or extra hint changes neither the swap nor the exported state', async () => {
  const plain = await createSession()
  const expected = await plain.call(swap)
  expect(expected.ok).toBe(true)
  const page = copies()
  const hints = sampleKeys(as)
  const spy = vi.spyOn(globalThis, 'fetch')
  const first = await page.open(hints.filter(key => key !== instance(soroswap)).concat(instance(blend)))
  const check = async (copy: typeof first) => {
    expect({ ...await copy.call(swap), ms: 0 }).toEqual({ ...expected, ms: 0 })
    expect(await copy.exportWorld()).toEqual(await plain.exportWorld())
  }
  const batches = () => spy.mock.calls.slice(4).map(([, init]) => JSON.parse(init!.body as string).params.keys.sort())
  await check(first)
  expect(batches()).toEqual([[instance(soroswap)], hints.sort()])
  await check(await page.open(hints))
  expect(batches()).toEqual([[instance(soroswap)], hints, hints])
})

it('reads the mainnet column again even while the same balances are cached', async () => {
  const caller = holders[0]
  const page = copies()
  const bench = new Bench(await page.open(sampleKeys(caller)))
  const rows = await bench.sampleRows(caller, pool)
  const answer = fetch
  let ledger = 100
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const reply = await (await answer(url, init)).json()
    if (reply.result.entries) reply.result.latestLedger = ++ledger
    return Response.json(reply)
  })
  for (const count of [1, 2]) {
    const reading = await onMainnet(rows)
    expect(reading.values).toEqual(rows.map(r => r.before))
    expect(reading.ledger).toBe(ledger)
    const requests = spy.mock.calls.map(([, init]) => JSON.parse(init!.body as string).params.keys ?? [])
    const balances = rows.flatMap(r => balanceKeys(r.asset, r.address))
    expect(requests.filter(keys => balances.every(k => keys.includes(k)))).toHaveLength(count)
  }
})

it('shows mainnet beside an asset whose keys the hints do not cover', async () => {
  const answer = fetch
  let ledger = 100
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const reply = await (await answer(url, init)).json()
    if (reply.result.entries) reply.result.latestLedger = ++ledger
    return Response.json(reply)
  })
  // The pool share is a WASM token, so its code is one more read.
  const row = { asset: pool, address: as, who: '', symbol: '', decimals: 7, before: '', after: '' }
  const reading = await onMainnet([row])
  expect(reading.values).toEqual(['0.00'])
  expect([reading.ledger, reading.lastLedger]).toEqual([ledger, ledger])
})

it('recomputes every row and reports the final range if balances keep discovering keys', async () => {
  const answer = fetch
  let ledger = 100
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const reply = await (await answer(url, init)).json()
    if (reply.result.entries) reply.result.latestLedger = ++ledger
    return Response.json(reply)
  })
  const extra = [pool, soroswap, blend].map(instance)
  vi.spyOn(Session.prototype, 'balance').mockImplementation(async function (this: Session, asset) {
    if (asset === xlm) await this.getEntries([extra.shift()!])
    return BigInt(ledger) * unit
  })
  const rows = [usdc, xlm].map(asset => ({ asset, address: as, who: '', symbol: '', decimals: 7, before: '', after: '' }))
  const reading = await onMainnet(rows)
  expect(extra).toHaveLength(0)
  expect(reading.values).toEqual([`${ledger - 1}.00`, `${ledger}.00`])
  expect([reading.ledger, reading.lastLedger]).toEqual([ledger - 1, ledger])
})

it('splits large batches and forgets failed reads immediately', async () => {
  const page = copies()
  const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 400 }))
  const keys = Array.from({ length: 201 }, (_, i) => String(i))
  await expect(page.entries([keys[0]])).rejects.toThrow('400')
  await page.entries([...keys, ...keys])
  expect(spy.mock.calls.map(([, init]) => JSON.parse(init!.body as string).params.keys.length)).toEqual([1, 200, 1])
})

it('uses the same network reads when opening a shared copy without sharing writes', async () => {
  const page = copies()
  const first = await page.open(sampleKeys(holders[0]))
  await first.spec(soroswap)
  const link = await first.exportWorld()
  const spy = vi.spyOn(globalThis, 'fetch')
  const copy = await Bench.open(link, page.entries)
  await first.getEntries([instance(usdc), ...balanceKeys(usdc, as)])
  const held = await first.balance(usdc, holders[0])
  await copy.session.setBalance(usdc, holders[0], 100n * unit)
  expect(await first.balance(usdc, holders[0])).toBe(held)
  expect(await copy.session.balance(usdc, holders[0])).toBe(100n * unit)
  expect(spy).not.toHaveBeenCalled()
})
