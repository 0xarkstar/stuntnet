import { Address, Networks, xdr } from '@stellar/stellar-sdk'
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

test('invalid health and network replies use the next provider', async () => {
  const health = { status: 'healthy', latestLedger: 25, latestLedgerCloseTime: '123' }
  const network = { passphrase: Networks.PUBLIC, protocolVersion: 30 }
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    for (const bad of [
      { ...health, status: 'unhealthy' }, { ...health, latestLedger: 1.5 },
      ...[undefined, null, false, '', '1.5', 1.5].map(latestLedgerCloseTime => ({ ...health, latestLedgerCloseTime }))
    ]) {
      fetch.mockClear().mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: bad }))
        .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: health }))
      await expect(reader('mainnet')('getHealth')).resolves.toEqual(health)
      expect(fetch).toHaveBeenCalledTimes(2)
    }
    fetch.mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { ...network, protocolVersion: 1.5 } }))
      .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: network }))
    await expect(reader('mainnet')('getNetwork')).resolves.toEqual(network)
  } finally { fetch.mockRestore() }
})

test('a wrong network identifies the server without exposing URL parameters', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    jsonrpc: '2.0', id: 1, result: { passphrase: Networks.PUBLIC, protocolVersion: 30 }
  }))
  try {
    const call = reader('testnet', ['https://one.invalid/private?key=hidden', 'https://two.invalid'])
    await expect(call('getNetwork')).rejects.toThrow(/one\.invalid.*testnet$/)
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally { fetch.mockRestore() }
})

test('retries both busy providers after a pause, respecting Retry-After for each', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  const urls = ['https://one.invalid', 'https://two.invalid']
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '4' } }))
    .mockResolvedValueOnce(new Response(null, { status: 503, headers: { 'Retry-After': 'Thu, 01 Jan 2026 00:00:02 GMT' } }))
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 7, closeTime: '123' } }))
  try {
    const pending = reader('mainnet', urls)('getLatestLedger').catch(error => error)
    await vi.advanceTimersByTimeAsync(1999)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(urls)
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([...urls, urls[1]])
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toEqual({ sequence: 7, closeTime: '123' })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([...urls, urls[1], urls[0]])
  } finally { fetch.mockRestore(); vi.useRealTimers() }
})

test('cancelling during the retry pause stops both reads', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))
  try {
    const pending = reader('mainnet', undefined, controller.signal)('getLedgerEntries')
    const done = expect(pending).rejects.toMatchObject({ name: 'RpcUnavailable' })
    await vi.advanceTimersByTimeAsync(100)
    expect(fetch).toHaveBeenCalledTimes(2)
    controller.abort()
    await done
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  } finally { fetch.mockRestore(); vi.useRealTimers() }
})

test('never retries earlier than instructed to fit a read deadline', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
  try {
    await expect(reader('mainnet')('getLedgerEntries')).rejects.toThrow('429')
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally { fetch.mockRestore() }
})

test('only reads, retries HTTP 429 and stops at the second provider', async () => {
  const call = reader('mainnet', ['https://one.invalid', 'https://two.invalid', 'https://three.invalid'])
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 2, closeTime: '123' } }))
    .mockImplementation(async () => new Response(null, { status: 429 }))
  try {
    await expect(call('sendTransaction' as never)).rejects.toThrow('Read-only')
    expect(fetch).not.toHaveBeenCalled()
    expect(await call('getLatestLedger')).toEqual({ sequence: 2, closeTime: '123' })
    await expect(call('getLedgerEntries')).rejects.toThrow('429')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://one.invalid', 'https://two.invalid', 'https://two.invalid', 'https://one.invalid',
      'https://two.invalid', 'https://one.invalid'
    ])
  } finally { fetch.mockRestore() }
})

test('falls back on transport failures, timeouts and 5xx, preserving the last failure', async () => {
  const urls = ['https://one.invalid', 'https://two.invalid']
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    for (const failure of [new TypeError('offline'), new DOMException('timeout', 'TimeoutError'), 503]) {
      const call = reader('mainnet', urls)
      if (typeof failure === 'number') fetch.mockResolvedValueOnce(new Response(null, { status: failure }))
      else fetch.mockRejectedValueOnce(failure)
      fetch.mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 4, closeTime: '123' } }))
      await expect(call('getLatestLedger')).resolves.toEqual({ sequence: 4, closeTime: '123' })
      expect(fetch.mock.calls.slice(-2).map(([url]) => url)).toEqual(urls)
    }
    const call = reader('mainnet', urls)
    for (let i = 0; i < 2; i++) {
      fetch.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(new Response(null, { status: 502 }))
    }
    await expect(call('getLedgerEntries')).rejects.toThrow('502')
    fetch.mockResolvedValueOnce(new Response(null, { status: 400 }))
    await expect(call('getLatestLedger')).rejects.toThrow('400')
    fetch.mockImplementation(async () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'bad request' } }))
    await expect(call('getLatestLedger')).rejects.toThrow('RPC failed')
    expect(fetch).toHaveBeenCalledTimes(15)
  } finally { fetch.mockRestore() }
})

test('asks the second provider after a 403 or a JSON-RPC error', async () => {
  const urls = ['https://one.invalid', 'https://two.invalid']
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    for (const failure of [new Response(null, { status: 403 }),
      Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'unavailable' } })]) {
      fetch.mockClear().mockResolvedValueOnce(failure)
        .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { latestLedger: 7 } }))
      await expect(reader('mainnet', urls)('getLedgerEntries')).resolves.toEqual({ latestLedger: 7 })
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(urls)
    }
  } finally { fetch.mockRestore() }
})

test('invalid replies fail over without exposing the response body', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    for (const bad of ['<html>maintenance</html>', 'null', '{"result":{"sequence":4}}',
      '{"jsonrpc":"2.0","id":2,"result":{}}', '{"jsonrpc":"2.0","id":1,"result":{}}']) {
      fetch.mockResolvedValueOnce(new Response(bad))
        .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 5, closeTime: '123' } }))
      await expect(reader('mainnet')('getLatestLedger')).resolves.toEqual({ sequence: 5, closeTime: '123' })
    }
    fetch.mockImplementation(async () => new Response('<html>maintenance</html>'))
    await expect(reader('mainnet')('getLatestLedger')).rejects.toMatchObject({
      name: 'RpcUnavailable', message: 'Invalid RPC response'
    })
  } finally { fetch.mockRestore() }
})

test('a slow provider does not hold up a good reply, and the loser is cancelled', async () => {
  vi.useFakeTimers()
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockImplementationOnce((_, init) => new Promise((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
    }))
    .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { sequence: 5, closeTime: '123' } }))
  try {
    const pending = reader('mainnet')('getLatestLedger')
    await vi.advanceTimersByTimeAsync(1500)
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(pending).resolves.toEqual({ sequence: 5, closeTime: '123' })
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
  } finally { fetch.mockRestore(); vi.useRealTimers() }
})

test('a cancelled session stops the current read and skips the next provider', async () => {
  const controller = new AbortController()
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((_, init) => new Promise((_, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
  }))
  try {
    const pending = reader('mainnet', undefined, controller.signal)('getLatestLedger')
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'RpcUnavailable' })
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally { fetch.mockRestore() }
})

test('distinguishes exhausted providers from an invalid request', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    for (const failure of [new TypeError('offline'), new DOMException('slow', 'TimeoutError'), 429, 503]) {
      fetch.mockClear()
      if (typeof failure === 'number') fetch.mockResolvedValue(new Response(null, { status: failure }))
      else fetch.mockRejectedValue(failure)
      await expect(reader('mainnet')('getLatestLedger')).rejects.toMatchObject({ name: 'RpcUnavailable' })
      expect(fetch).toHaveBeenCalledTimes(4)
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
    expect(fetch).toHaveBeenCalledTimes(4)
  } finally { fetch.mockRestore() }
})
