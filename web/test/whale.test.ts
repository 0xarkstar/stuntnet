import { expect, it } from 'vitest'
import { usdc } from '@stuntnet/core'
import { fixture, user } from '../../core/test/fixture.ts'
import { holders, unit } from '../src/common.ts'
import { load, price, sell, undo } from '../src/whale.ts'
import { amount, rate, short, trouble } from '../src/format.ts'

it('sells a whole balance, crashes the price in the copy, and undoes it', async () => {
  const s = await fixture()
  await s.setBalance(usdc, user, 1_000_000n * unit)
  const world = await load(s, [user])
  expect(world.usdc).toBe(1_000_000n * unit)
  expect(s.history).toHaveLength(1)
  const sale = await sell(s, world.address)
  expect(sale.sold).toBe(world.usdc)
  expect(sale.price * 1000n).toBeLessThan(world.mainnet.price)
  expect((await price(await fixture(), user)).price).toBe(world.mainnet.price)
  expect(await undo(s, world.address)).toEqual({ usdc: world.usdc, price: world.mainnet.price })
})

it('skips a holder who cannot sell everything', async () => {
  await expect(load(await fixture(), [user])).rejects.toThrow('No large holder')
})

it('offers the staged pool if both live balances fall below the threshold', async () => {
  const s = await fixture()
  for (const address of holders) await s.setBalance(usdc, address, 99_999n * unit)
  const result = await load(s).catch(e => trouble(e))
  expect(result).toContain('100,000 USDC')
  expect(result).toContain('Make the same swap')
})

it('writes numbers and failures for people', () => {
  expect(amount(71965351832333n)).toBe('7,196,535.18')
  expect(amount(71965351832333n, 0)).toBe('7,196,535')
  expect(rate(85847236n)).toBe('8.58')
  expect(rate(2n)).toBe('0.0000002')
  expect(short(user)).toBe('GDPK…XSQX')
  expect(trouble(Object.assign(Error('RPC rate limit (429)'), { name: 'RpcUnavailable' }))).toContain('limiting')
})
