import { readFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { contract, xdr } from '@stellar/stellar-sdk'
import { usdc, xlm } from '@stuntnet/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Bench, decimal, onMainnet } from '../../shared/bench.ts'
import { holders, unit } from '../../shared/common.ts'
import { trouble } from '../../shared/format.ts'
import { fields, show, toArgs } from '../../shared/spec.ts'
import { translate } from '../src/testnet.ts'
import { replay } from './tape.ts'

const file = (path: string) => new Uint8Array(readFileSync(new URL(path, import.meta.url)))
const wasm = file('../../examples/floor_swap/floor_swap.wasm')
const as = holders[0]
beforeAll(replay)

describe('the sample contract on recorded mainnet state', () => {
  it('sells above the floor, stops below it, and survives a share', async () => {
    const b = await Bench.open()
    const { loaded: { address, own }, pool } = await b.sample(wasm)
    expect(own).toBe(true)
    const initial = await b.sampleRows(as, pool)
    expect(initial).toHaveLength(4)
    const sell = (amount: string) => b.run(address, 'swap_with_floor', [as, amount], as)

    const stopped = await sell('50,000,000,000')
    expect(stopped.problem).toMatchObject({
      title: 'The pool would pay less than the floor price', detail: 'BelowFloor, error 1, raised by this contract',
      raw: 'Error(Contract, #1)'
    })
    const sold = await sell('1000000000')
    const final = await b.sampleRows(as, pool)
    for (const row of sold.rows) {
      const matches = (r: typeof row) => row.asset === r.asset && row.address === r.address
      expect(initial.find(matches)?.after).toBe(row.before)
      expect(final.find(matches)?.after).toBe(row.after)
    }
    expect(sold.text).toMatch(/^Paid 100\.00 USDC, got \d+\.\d\d XLM$/)
    expect(sold.rows.map(r => r.who).sort()).toEqual(['Caller', 'Caller', 'Soroswap pool', 'Soroswap pool'])
    const real = await onMainnet(sold.rows)
    expect(real.values).toEqual(sold.rows.map(r => r.before))

    const quote = (x: Bench) => x.run(address, 'quote', ['1000000000'], as)
    const other = await Bench.open(await b.session.exportWorld())
    const { steps, loaded, outcome, rows } = await other.story()
    expect(steps.map(s => s.title.split(' ')[0])).toEqual(['New', 'swap_with_floor'])
    expect(steps[1].text).toContain(sold.text)
    expect(outcome).toMatchObject({ value: sold.value, hint: sold.hint })
    expect(rows.map(r => r.after)).toEqual(sold.rows.map(r => r.after))
    expect(rows.map(r => r.who)).toEqual(sold.rows.map(r => r.who))
    expect(loaded).toMatchObject({ address, own: true })
    expect(await other.wasm(address)).toEqual(wasm)
    expect((await quote(other)).value).toBe((await quote(b)).value)

    b.reset()
    await expect(b.load(address)).rejects.toThrow('no contract at this address')
  })

  it('names the asset received by the caller and keeps decimal guesses out of the headline', async () => {
    const b = await Bench.open()
    const { loaded: { address } } = await b.sample(wasm)
    const quote = await b.run(address, 'quote', ['1000000000'], as)
    const sale = await b.run(address, 'swap_with_floor', [as, '1000000000'], as)
    expect.soft(sale.hint).toBe(sale.text.split('got ')[1] + ' received')
    expect(quote.hint).toBeUndefined()
  })

  it('labels a deposit that returns the amount the caller paid', async () => {
    const b = await Bench.open()
    const { address } = await b.deploy(file('../../core/test/add.wasm'), as, [], 'vault.wasm')
    const payment = await b.session.preview({ contract: usdc, fn: 'transfer', args: [as, address, 10000000n], as })
    vi.spyOn(b.session, 'call').mockResolvedValueOnce({ ...payment, value: 10000000n })
    const deposit = await b.run(usdc, 'transfer', [as, address, '10000000'], as)
    expect(deposit.hint).toBe('1.00 USDC paid')
  })

  it('shows the received asset when both sides of a swap match the return value', async () => {
    const b = await Bench.open()
    const { loaded: { address } } = await b.sample(wasm)
    const sale = { contract: address, fn: 'swap_with_floor', args: [as, unit], as }
    const result = await b.session.preview(sale)
    const changes = result.changes.map(c => {
      const delta = c.delta > 0n ? unit : -unit
      return { ...c, delta, after: c.before + delta }
    })
    vi.spyOn(b.session, 'call').mockResolvedValueOnce({ ...result, changes, value: unit })
    expect((await b.run(address, sale.fn, [as, String(unit)], as)).hint).toBe('1.00 XLM received')
  })

  it('keeps the balances of earlier calls when the last shared call only reads', async () => {
    const b = await Bench.open()
    const { loaded: { address } } = await b.sample(wasm)
    const swap = () => b.run(address, 'swap_with_floor', [as, '100000000'], as)
    const first = await swap(), second = await swap()
    const quote = await b.run(address, 'quote', ['100000000'], as)
    const copy = await Bench.open(await b.session.exportWorld())
    const { outcome, rows, steps } = await copy.story()
    expect(steps.at(-1)?.text).toContain(quote.value)
    expect(outcome?.value).toBe(quote.value)
    expect(rows).toHaveLength(4)
    expect(rows.map(r => r.before)).toEqual(first.rows.map(r => r.before))
    expect(rows.map(r => r.after)).toEqual(second.rows.map(r => r.after))
  })

  it('recovers older transfers without inventing a result and rejects corrupt return data', async () => {
    const b = await Bench.open()
    const { address } = await b.deploy(file('../../core/test/add.wasm'), as, [], 'add.wasm')
    const sent = await b.run(usdc, 'transfer', [as, address, '10000000'], as)
    const world = JSON.parse(gunzipSync(Buffer.from(await b.session.exportWorld(), 'base64url')).toString())
    const open = () => Bench.open(gzipSync(JSON.stringify(world)).toString('base64url'))
    const last = world.actions.at(-1).item
    delete last.ret
    const { outcome, rows } = await (await open()).story()
    expect(rows.map(r => r.after)).toEqual(sent.rows.map(r => r.after))
    expect(outcome?.text).toBe('Paid 1.00 USDC')
    expect(outcome?.value).toBeUndefined()
    last.ret = 'corrupt'
    await expect(open()).rejects.toThrow()
  })

  it('opens the contract that returned the result even after another deployment', async () => {
    const b = await Bench.open()
    const balance = await b.run(usdc, 'balance', [as], as)
    await b.deploy(file('../../core/test/add.wasm'), as, [], 'add.wasm')
    const { loaded, fn, outcome } = await (await Bench.open(await b.session.exportWorld())).story()
    expect(loaded?.address).toBe(usdc)
    expect(fn).toBe('balance')
    expect(outcome?.hint).toBe(balance.hint)
  })

  it('names errors raised by the asset contract underneath', async () => {
    const b = await Bench.open()
    const r = await b.run(usdc, 'transfer', [as, xlm, '9'.repeat(18)], as)
    expect(r.problem?.title).toContain('balance is too small')
  })

  it('keeps nothing when a constructor refuses its values', async () => {
    const b = await Bench.open()
    await expect(b.deploy(wasm, as, [as, xlm, usdc, xlm, '0'], 'x')).rejects.toThrow('The amount and the floor must be above zero. NotPositive, error 2, raised by this contract')
    expect(b.session.history).toEqual([])
  })
})

it('builds a form for every type and reads it back', () => {
  const t = xdr.ScSpecTypeDef
  const inputs = {
    n: t.scSpecTypeU32(), big: t.scSpecTypeI128(), yes: t.scSpecTypeBool(), who: t.scSpecTypeAddress(),
    word: t.scSpecTypeSymbol(), hash: t.scSpecTypeBytesN(new xdr.ScSpecTypeBytesN({ n: 2 })),
    maybe: t.scSpecTypeOption(new xdr.ScSpecTypeOption({ valueType: t.scSpecTypeU64() })),
    list: t.scSpecTypeVec(new xdr.ScSpecTypeVec({ elementType: t.scSpecTypeI128() }))
  }
  const spec = new contract.Spec([xdr.ScSpecEntry.scSpecEntryFunctionV0(new xdr.ScSpecFunctionV0({
    name: 'f', doc: '', outputs: [],
    inputs: Object.entries(inputs).map(([name, type]) => new xdr.ScSpecFunctionInputV0({ name, type, doc: '' }))
  }))])
  const form = fields(spec, 'f', Object.keys(inputs))
  expect(form.map(f => f.kind)).toEqual(['integer', 'integer', 'bool', 'address', 'text', 'hex', 'integer', 'json'])
  expect(form.at(-1)!.value).toBe('["0"]')
  const typed = ['7', '1,000', 'true', as, 'hi', '0x01ff', '', '["170141183460469231731687303715884105727", 2]']
  const back = toArgs(spec, 'f', form, typed).map((v, i) => spec.scValToNative<unknown>(v, Object.values(inputs)[i]))
  expect(back.slice(0, 5)).toEqual([7, 1000n, true, as, 'hi'])
  expect(back[6]).toBeNull()
  expect(show(back[7])).toBe('[ "170141183460469231731687303715884105727", "2" ]')
  for (const [i, bad] of [[0, 'x'], [3, 'S123'], [5, 'abc'], [7, '[']] as const) {
    expect(() => toArgs(spec, 'f', form, typed.with(i, bad))).toThrow(form[i].name)
  }
})

it('writes amounts and translates values for testnet', () => {
  expect(decimal(-15n, 1)).toBe('-1.50')
  expect(decimal(1n, 7)).toBe('0.0000001')
  expect(decimal(10n ** 18n, 18)).toBe('1.00')
  const t = translate([as, usdc, '5'], as)
  expect(t.changed).toEqual([true, true, false])
  expect(t.values[0]).toBe(t.account)
})

describe('who is blamed for a failure', () => {
  const nested = file('../../core/test/nested.wasm')

  it('names the contract that returned the code, not the one it caught', async () => {
    const b = await Bench.open()
    const { address } = await b.deploy(nested, as, [xlm, 'none'], 'nested.wasm')
    const { problem } = await b.run(address, 'caught', [xlm], as)
    expect(problem).toMatchObject({ title: 'Request timed out', detail: 'RequestTimedOut, error 10, raised by this contract' })
  })

  it('explains constructor failures without calling them an outage', async () => {
    const b = await Bench.open()
    const refused = (mode: string) => b.deploy(nested, as, [xlm, mode], 'nested.wasm').then(() => '', trouble)
    expect(await refused('catch')).toContain('RequestTimedOut, error 10, raised by this contract')
    expect(await refused('pass')).toContain('Error 8, raised by XLM')
    expect(await refused('budget')).toContain('more computing than the network allows')
  })
})
