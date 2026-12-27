import { readFileSync } from 'node:fs'
import { brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib'
import { expect, test, vi } from 'vitest'
import { Networks, xdr } from '@stellar/stellar-sdk'
import { createSession, importWorld, soroswap, usdc, xlm } from '../index.ts'
import { enc, networkId, pin } from '../state.ts'
import { fixture, snapshot, user } from './fixture.ts'

const decode = (s: string) => JSON.parse(gunzipSync(Buffer.from(s, 'base64url')).toString())
const encode = (obj: unknown) => gzipSync(JSON.stringify(obj)).toString('base64url')

test('two swaps survive a ledger change, fetching code by hash only', async () => {
  const s = await fixture()
  const input = {
    as: user, contract: soroswap, fn: 'swap_exact_tokens_for_tokens',
    args: [10000000000n, 1n, [usdc, xlm], user, BigInt(snapshot.time + 3600)]
  }
  expect((await s.call(input)).ok).toBe(true)
  const first = await s.balance(xlm, user)
  expect((await s.call(input)).ok).toBe(true)
  const saved = await s.exportWorld()
  expect(saved).toMatch(/^[\w-]+$/)
  const rpc = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, options) => {
    const { method, params: { keys } } = JSON.parse(String(options?.body))
    expect(method).toBe('getLedgerEntries')
    expect(keys).toHaveLength(2)
    const entries = keys.map((key: string) => {
      const entry = xdr.LedgerEntry.fromXDR(snapshot.base[key][0], 'base64')
      expect(entry.data.type).toBe('contractCode')
      return { key, xdr: enc(entry.data), lastModifiedLedgerSeq: snapshot.seq + 1000, liveUntilLedgerSeq: snapshot.seq + 2000 }
    })
    return Response.json({ jsonrpc: '2.0', id: 1, result: { entries, latestLedger: snapshot.seq + 1000 } })
  })
  try {
    const restored = await importWorld(saved)
    expect(await restored.exportWorld()).toBe(saved)
    expect(await restored.balance(xlm, user)).toBe(await s.balance(xlm, user))
    expect((await restored.preview(input)).value).toEqual((await s.preview(input)).value)
    restored.undo()
    expect(await restored.balance(xlm, user)).toBe(first)
    expect(rpc).toHaveBeenCalledTimes(1)
  } finally { rpc.mockRestore() }
})

test('local code, overrides, time and undo survive offline import', async () => {
  const s = await fixture()
  const wasm = readFileSync(new URL('./add.wasm', import.meta.url))
  const contract = await s.deploy({ wasm, as: user })
  await s.setBalance(xlm, user, 30000000000000n)
  s.advance(11)
  const copy = await importWorld(await s.exportWorld())
  expect(copy.history).toEqual(s.history)
  expect(copy.ledger).toBe(snapshot.seq + 3)
  expect(copy.closeTime).toBe(snapshot.time + 11)
  expect((await copy.preview({ contract, fn: 'add', args: [1, 2], as: user })).value).toBe(3)
  copy.reset()
  expect(copy.ledger).toBe(snapshot.seq)
  await expect(copy.spec(contract)).rejects.toThrow()
})

test('rejects malformed worlds, invalid fields, substituted keys and bad code', async () => {
  const s = await fixture()
  const wasm = readFileSync(new URL('./add.wasm', import.meta.url))
  await s.deploy({ wasm, as: user })
  const saved = await s.exportWorld()
  const world = decode(saved)
  await expect(importWorld('!')).rejects.toThrow()
  await expect(importWorld(encode({ ...world, network: 'testnet' }))).rejects.toThrow()
  await expect(importWorld(encode({ ...world, initial: { ...world.initial, max: -1 } }))).rejects.toThrow()
  const writes = world.actions[0].writes
  const [a, b] = Object.keys(writes)
  const wrong = decode(saved)
  wrong.actions[0].writes[a] = writes[b]
  await expect(importWorld(encode(wrong))).rejects.toThrow()
  const key = Object.keys(writes).find(k => xdr.LedgerKey.fromXDR(k, 'base64').type === 'contractCode')!
  const entry = xdr.LedgerEntry.fromXDR(writes[key][0], 'base64')
  if (entry.data.type !== 'contractCode') throw Error('Expected code')
  entry.data.contractCode.code[0] ^= 1
  writes[key][0] = enc(entry)
  await expect(importWorld(encode(world))).rejects.toThrow()
})

test('even a user upload matching upstream code can reopen offline', async () => {
  const s = await fixture()
  const code = Object.keys(snapshot.base).find(k => xdr.LedgerKey.fromXDR(k, 'base64').type === 'contractCode')!
  const data = xdr.LedgerEntry.fromXDR(snapshot.base[code][0], 'base64').data
  if (data.type !== 'contractCode') throw Error('Expected code')
  const id = await s.deploy({ wasm: data.contractCode.code, as: user })
  const copy = await importWorld(await s.exportWorld(), { rpcUrls: ['invalid'] })
  expect(await copy.spec(id)).toEqual(await s.spec(id))
})

function budgetFixture() {
  const file = readFileSync(new URL('../../accuracy/budget.json.br', import.meta.url))
  const { headers, settings } = JSON.parse(brotliDecompressSync(file).toString())
  const header = xdr.LedgerHeaderHistoryEntry.fromXDR(Object.values(headers)[0] as string, 'base64').header
  return { header, settings }
}

test('loads the network budget again on import and rejects user-supplied limits', async () => {
  const { header, settings } = budgetFixture()
  const rpc = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, options) => {
    const { method, params } = JSON.parse(String(options?.body))
    if (method === 'getHealth') return Response.json({ jsonrpc: '2.0', id: 1, result: {
      status: 'healthy', latestLedger: header.ledgerSeq, latestLedgerCloseTime: String(header.scpValue.closeTime)
    } })
    if (method === 'getNetwork') return Response.json({ jsonrpc: '2.0', id: 1, result: {
      passphrase: Networks.PUBLIC, protocolVersion: header.ledgerVersion
    } })
    expect(method).toBe('getLedgerEntries')
    expect(params.keys.sort()).toEqual(Object.keys(settings.base).sort())
    const entries = params.keys.map((key: string) => {
      const entry = xdr.LedgerEntry.fromXDR(settings.base[key][0], 'base64')
      return { key, xdr: enc(entry.data), lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq }
    })
    return Response.json({ jsonrpc: '2.0', id: 1, result: { entries, latestLedger: settings.seq } })
  })
  try {
    const [session, other] = await Promise.all([createSession(), createSession()])
    expect(rpc).toHaveBeenCalledTimes(3)
    other.advance(5)
    expect(session.ledger).toBe(header.ledgerSeq)
    const saved = await session.exportWorld()
    const restored = await importWorld(saved)
    expect(await restored.exportWorld()).toBe(saved)
    expect(rpc).toHaveBeenCalledTimes(4)
    const world = decode(saved)
    expect(world.initial).toMatchObject({
      time: Number(header.scpValue.closeTime), protocol: header.ledgerVersion, reserve: 5_000_000
    })
    world.initial.reserve = 6_000_000
    const prior = await importWorld(encode(world))
    expect(decode(await prior.exportWorld()).initial.reserve).toBe(6_000_000)
    world.initial.budget = { compute: 'forged' }
    await expect(importWorld(encode(world))).rejects.toThrow('Invalid world')
  } finally { rpc.mockRestore() }
})

test('a custom fallback cannot supply a clock from another network', async () => {
  const { settings } = budgetFixture()
  const rpcUrls = ['https://one.invalid', 'https://two.invalid']
  const rpc = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const { method } = JSON.parse(String(options?.body))
    if (method === 'getHealth' && url === rpcUrls[0]) return new Response(null, { status: 503 })
    const result = method === 'getNetwork'
      ? { passphrase: url === rpcUrls[0] ? Networks.PUBLIC : Networks.TESTNET, protocolVersion: 30 }
      : { status: 'healthy', latestLedger: 25, latestLedgerCloseTime: '123' }
    return Response.json({ jsonrpc: '2.0', id: 1, result })
  })
  try {
    await expect(pin({ rpcUrls }, async () => settings)).rejects.toThrow(/two[.]invalid.*mainnet/)
  } finally { rpc.mockRestore() }
})

test('an older RPC without a health close time supplies the clock and reserve via its header', async () => {
  const { header, settings } = budgetFixture()
  const replies = {
    getHealth: { status: 'healthy', latestLedger: header.ledgerSeq - 1 },
    getNetwork: { passphrase: Networks.TESTNET, protocolVersion: header.ledgerVersion },
    getLatestLedger: { sequence: header.ledgerSeq, closeTime: String(header.scpValue.closeTime),
      headerXdr: enc(new xdr.LedgerHeader({ ...header, baseReserve: 6_000_000 })) }
  }
  const rpcUrls = ['https://one.invalid', 'https://two.invalid']
  const rpc = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const method: keyof typeof replies = JSON.parse(String(options?.body)).method
    const result = url === rpcUrls[0] && method === 'getLatestLedger'
      ? { ...replies.getLatestLedger, closeTime: 'invalid' } : replies[method]
    return Response.json({ jsonrpc: '2.0', id: 1, result })
  })
  try {
    const { ledger } = await pin({ network: 'testnet', passphrase: 'local' }, async () => settings)
    expect(ledger).toMatchObject({ network: networkId('testnet', 'local'), protocol: header.ledgerVersion,
      time: Number(header.scpValue.closeTime), seq: header.ledgerSeq, reserve: 6_000_000 })
    expect(rpc).toHaveBeenCalledTimes(3)

    const other = await pin({ network: 'testnet', rpcUrls, passphrase: 'local' }, async () => settings)
    expect(other.ledger).toEqual(ledger)
  } finally { rpc.mockRestore() }
})

test('rejects out-of-range dates and ledger numbers, including advances in shared history', async () => {
  const s = await fixture()
  s.advance(1)
  const world = decode(await s.exportWorld())
  const lastTime = 8_640_000_000_000
  const lastLedger = 2 ** 32 - world.initial.max
  const saved = (time: number, seq: number, actions = world.actions) =>
    encode({ ...world, initial: { ...world.initial, time, seq }, actions })
  await expect(importWorld(saved(lastTime + 1, snapshot.seq, []))).rejects.toThrow(/time/i)
  await expect(importWorld(saved(snapshot.time, lastLedger + 1, []))).rejects.toThrow(/ledger/i)
  await expect(importWorld(saved(lastTime, snapshot.seq))).rejects.toThrow(/time/i)
  await expect(importWorld(saved(snapshot.time, lastLedger))).rejects.toThrow(/ledger/i)
  const copy = await importWorld(saved(lastTime - 1, lastLedger - 1))
  expect(copy.closeTime).toBe(lastTime)
  expect(copy.ledger).toBe(lastLedger)
  expect(() => copy.advance(1)).toThrow(/time/i)
})

test('checks the whole clock history before contacting RPC to restore a world', async () => {
  const s = await fixture()
  s.advance(1)
  s.advance(1)
  const world = decode(await s.exportWorld())
  world.initial.time = 8_640_000_000_000 - 1
  world.initial.budget = true
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))
  try {
    await expect(importWorld(encode(world))).rejects.toThrow(/time/i)
    expect(fetch).not.toHaveBeenCalled()
  } finally { fetch.mockRestore() }
})

test('rejects invalid source and expiration ledger numbers', async () => {
  const s = await fixture()
  await s.balance(xlm, user)
  const world = decode(await s.exportWorld())
  const key = Object.keys(world.base).find(k => world.base[k]?.[1] != null)!
  world.sources[key] = 2 ** 32
  await expect(importWorld(encode(world))).rejects.toThrow(/ledger/i)
  world.sources[key] = snapshot.seq
  world.base[key][1] = -1
  await expect(importWorld(encode(world))).rejects.toThrow(/ledger/i)
})
