import { Address, xdr } from '@stellar/stellar-sdk'
import { expect, test, vi } from 'vitest'
import { Session, soroswap, usdc, xlm } from '../index.ts'
import { enc, reader } from '../state.ts'
import { fixture, snapshot, user } from './fixture.ts'

test('discovery batches the new keys and retains prior reads with provenance', async () => {
  const { seq, protocol, time, reserve, temp, persistent, max, network } = snapshot
  const batches: string[][] = []
  const session = new Session('mainnet', { seq, protocol, time, reserve, temp, persistent, max, network },
    async keys => {
      batches.push(keys)
      return { seq: seq + batches.length, base: Object.fromEntries(keys.map(k => [k, snapshot.base[k] ?? null])) }
    })
  const input = {
    as: user, contract: soroswap, fn: 'swap_exact_tokens_for_tokens',
    args: [10000000000n, 1n, [usdc, xlm], user, BigInt(time + 3600)]
  }
  const first = await session.preview(input)
  expect(first.ok).toBe(true)
  // The exploratory run also asks for the issuer while the trustline is unknown.
  const issuer = new Address('GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN').toScAddress()
  if (issuer.type !== 'scAddressTypeAccount') throw Error('Expected issuer account')
  const key = enc(xdr.LedgerKey.account(new xdr.LedgerKeyAccount(issuer)))
  expect(batches.at(-1)?.sort()).toEqual([...Object.keys(snapshot.base), key].sort())
  expect(first.ledgers).toEqual([seq + batches.length])
  expect(Object.keys(first.readLedgers)).toHaveLength(first.reads)
  expect(first.readLedgers).not.toHaveProperty(key)
  expect(new Set(Object.values(first.readLedgers))).toEqual(new Set(first.ledgers))
  expect(first.mixed).toBe(false)
  const count = batches.length
  expect((await session.call(input)).value).toEqual(first.value)
  expect(batches).toHaveLength(count)
  await session.balance(usdc, soroswap)
  const next = await session.preview(input)
  expect(Object.values(next.readLedgers)).toContain(null)
  expect(Object.values(next.readLedgers)).toContain(seq + count)
  expect(Object.values(next.readLedgers)).not.toContain(seq + batches.length)
  expect(next.mixed).toBe(true)
  expect(next.ledgers).toHaveLength(2)
})

test('only reads, retries HTTP 429 and stops at the second provider', async () => {
  const call = reader('mainnet', ['https://one.invalid', 'https://two.invalid', 'https://three.invalid'])
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ result: { sequence: 2 } }))
    .mockImplementation(async () => new Response(null, { status: 429 }))
  try {
    await expect(call('sendTransaction' as never)).rejects.toThrow('Read-only')
    expect(fetch).not.toHaveBeenCalled()
    expect(await call('getLatestLedger')).toEqual({ sequence: 2 })
    await expect(call('getLedgerEntries')).rejects.toThrow('429')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://one.invalid', 'https://two.invalid', 'https://one.invalid', 'https://two.invalid'
    ])
  } finally { fetch.mockRestore() }
})

test('falls back on transport failures, timeouts and 5xx, preserving the last failure', async () => {
  const call = reader('mainnet', ['https://one.invalid', 'https://two.invalid'])
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    for (const failure of [new TypeError('offline'), new DOMException('timeout', 'TimeoutError'), 503]) {
      if (typeof failure === 'number') fetch.mockResolvedValueOnce(new Response(null, { status: failure }))
      else fetch.mockRejectedValueOnce(failure)
      fetch.mockResolvedValueOnce(Response.json({ result: { sequence: 4 } }))
      await expect(call('getLatestLedger')).resolves.toEqual({ sequence: 4 })
      expect(fetch).toHaveBeenLastCalledWith('https://two.invalid', expect.anything())
    }
    fetch.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(new Response(null, { status: 502 }))
    await expect(call('getLedgerEntries')).rejects.toThrow('502')
    fetch.mockResolvedValueOnce(new Response(null, { status: 400 }))
    await expect(call('getLatestLedger')).rejects.toThrow('400')
    fetch.mockResolvedValueOnce(Response.json({ error: { code: -1 } }))
    await expect(call('getLatestLedger')).rejects.toThrow('RPC failed')
    expect(fetch).toHaveBeenCalledTimes(10)
  } finally { fetch.mockRestore() }
})

test('marks only exhausted transport, timeout, rate limit and server failures as unavailable', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    for (const failure of [new TypeError('offline'), new DOMException('slow', 'TimeoutError'), 429, 503]) {
      fetch.mockClear()
      if (typeof failure === 'number') fetch.mockResolvedValue(new Response(null, { status: failure }))
      else fetch.mockRejectedValue(failure)
      await expect(reader('mainnet')('getLatestLedger')).rejects.toMatchObject({ name: 'RpcUnavailable' })
      expect(fetch).toHaveBeenCalledTimes(2)
    }
    fetch.mockResolvedValue(new Response(null, { status: 400 }))
    await expect(reader('mainnet')('getLatestLedger')).rejects.toMatchObject({ name: 'Error' })
  } finally { fetch.mockRestore() }
})

test('a failed read during a call rejects instead of losing the RPC error name', async () => {
  const original = await fixture()
  const session = await Session.importWorld(await original.exportWorld())
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))
  try {
    await expect(session.call({ contract: xlm, fn: 'balance', args: [user], as: user }))
      .rejects.toMatchObject({ name: 'RpcUnavailable' })
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally { fetch.mockRestore() }
})
