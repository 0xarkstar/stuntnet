import { describe, expect, it } from 'vitest'
import { Address } from '@stellar/stellar-sdk'
import { blend, importWorld, soroswap, usdc, xlm } from '../index.ts'
import { fixture, snapshot, user } from './fixture.ts'

const swap = {
  as: user, contract: soroswap, fn: 'swap_exact_tokens_for_tokens',
  args: [10000000000n, 1n, [usdc, xlm], user, BigInt(snapshot.time + 3600)]
}
describe('recorded mainnet swap', () => {
  it('converts arguments, previews and keeps price impact until undone', async () => {
    const s = await fixture()
    const fn = (await s.spec(soroswap)).find(f => f.name === swap.fn)
    expect(fn?.inputs.map(i => i.type)).toEqual(['i128', 'i128', 'vec<address>', 'address', 'u64'])
    const before = await s.balance(usdc, user)
    const preview = await s.preview(swap)
    expect(preview.error).toBeUndefined()
    expect(preview.value).toEqual([10000000000n, 45518984357n])
    expect(preview.auths).toHaveLength(1)
    expect(preview.events[0].topics[0]).toBe('transfer')
    expect(preview.changes).toHaveLength(4)
    expect(preview.cpu).toBeGreaterThan(0)
    expect(preview.reads).toBe(10)
    expect(s.history).toEqual([])
    expect(await s.balance(usdc, user)).toBe(before)
    const [one, two] = await Promise.all([s.call(swap), s.call(swap)])
    expect(one.value).toEqual(preview.value)
    expect(two.value).toEqual([10000000000n, 16390085527n])
    expect(await s.balance(usdc, user)).toBe(before - 20000000000n)
    s.undo()
    expect(await s.balance(usdc, user)).toBe(before - 10000000000n)
    s.reset()
    expect(await s.balance(usdc, user)).toBe(before)
  })

  it('preserves the prior state after a failed call', async () => {
    const s = await fixture()
    s.advance(3605)
    const failed = await s.call(swap)
    expect(failed.ok).toBe(false)
    expect(failed.error).toBe('Error(Contract, #503)')
    expect(failed.errorName).toBe('RouterDeadlineExpired')
    expect(failed.diagnostics.length).toBeGreaterThan(0)
    expect(failed.entries).toEqual({})
    expect(s.history).toHaveLength(1)
    s.undo()
    expect(s.ledger).toBe(snapshot.seq)
    expect((await s.call(swap)).ok).toBe(true)
  })

  it('keeps an unmapped contract error intact', async () => {
    const s = await fixture()
    const failed = await s.preview({ contract: xlm, fn: 'transfer', args: [user, soroswap, -1n], as: user })
    expect(failed.error).toBe('Error(Contract, #8)')
    expect(failed.errorName).toBeUndefined()
  })

  it('accepts named arguments and ScVals for asset contracts', async () => {
    const s = await fixture()
    const input = { contract: xlm, as: soroswap, fn: 'balance' }
    const native = await s.preview({ ...input, args: { id: user } })
    expect(native.ok).toBe(true)
    const raw = await s.preview({ ...input, args: [new Address(user).toScVal()] })
    expect(raw.value).toBe(native.value)
  })
})

it.each([blend, Address.account(new Uint8Array(32)).toString()])(
  'allows repeated transfers authorized by non-source %s across a world export', async from => {
    const session = await fixture()
    await session.setBalance(xlm, from, 1000000000n)
    const input = { contract: xlm, fn: 'transfer', as: from === blend ? blend : user, args: [from, user, 10n] }
    const first = await session.call(input)
    expect(first.error).toBeUndefined()
    const preview = await session.preview(input)
    expect(preview.error).toBeUndefined()
    expect(preview.auths).not.toEqual(first.auths)

    const saved = await session.exportWorld()
    const restored = await importWorld(saved, { rpcUrls: ['invalid'] })
    expect(await restored.exportWorld()).toBe(saved)
    for (const s of [session, restored]) {
      const second = await s.call(input)
      expect(second.ok).toBe(true)
      expect(second.auths).toEqual(preview.auths)
      expect(await s.balance(xlm, from)).toBe(999999980n)
    }
    expect(await restored.exportWorld()).toBe(await session.exportWorld())
  }
)
