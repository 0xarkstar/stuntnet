import { Address } from '@stellar/stellar-sdk'
import { expect, test } from 'vitest'
import { soroswap, usdc, xlm } from '../known.ts'
import { fixture, user as holder } from './fixture.ts'

const pool = 'CAM7DY53G63XA4AJRS24Z6VFYAFSSF76C3RZ45BE5YU3FQS5255OOABP'
const fresh = Address.account(new Uint8Array(32)).toString()

test.each([[xlm, holder], [usdc, holder], [usdc, pool]])('override %s for %s and undo', async (asset, address) => {
  const session = await fixture()
  const before = await session.balance(asset, address)
  await session.setBalance(asset, address, 9000000000n)
  expect(await session.balance(asset, address)).toBe(9000000000n)
  expect(session.history.at(-1)).toMatchObject({ kind: 'override', asset, address })
  session.undo()
  expect(await session.balance(asset, address)).toBe(before)
})

test('create an account, trustline and contract balance', async () => {
  const session = await fixture()
  for (const [asset, address] of [[xlm, fresh], [usdc, fresh], [usdc, soroswap]]) {
    await session.setBalance(asset, address, 70000000n)
    expect(await session.balance(asset, address)).toBe(70000000n)
  }
})

test('reject invalid amounts and non-asset contracts without writing', async () => {
  const session = await fixture()
  await expect(session.setBalance(xlm, fresh, 1n)).rejects.toThrow('reserve')
  await expect(session.setBalance(xlm, holder, -1n)).rejects.toThrow()
  await expect(session.setBalance(usdc, holder, 1n << 63n)).rejects.toThrow()
  await expect(session.setBalance(usdc, pool, 1n << 127n)).rejects.toThrow()
  await expect(session.setBalance(soroswap, pool, 42n)).rejects.toThrow()
  expect(session.history).toHaveLength(0)
})

test('report both sides of a transfer from a contract to a trustline', async () => {
  const session = await fixture()
  await session.setBalance(usdc, soroswap, 125n)
  const result = await session.call({
    as: soroswap, contract: usdc, fn: 'transfer', args: [soroswap, holder, 125n]
  })
  expect(result.ok).toBe(true)
  expect(result.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ asset: usdc, address: soroswap, before: 125n, after: 0n, delta: -125n }),
    expect.objectContaining({ asset: usdc, address: holder, delta: 125n })
  ]))
})
