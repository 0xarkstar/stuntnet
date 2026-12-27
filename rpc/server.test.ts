import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { brotliDecompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  Address, Contract, Keypair, Networks, Operation, rpc, scValToNative,
  SorobanDataBuilder, Transaction, TransactionBuilder, xdr,
} from '@stellar/stellar-sdk'
import { blend, xlm } from '@stuntnet/core'
import { fixture, user } from '../core/test/fixture.ts'
import { checkHost, listen } from './server.ts'
import { passphrase } from './service.ts'

let server: ReturnType<typeof listen>
let client: rpc.Server
let url: string
let key: Keypair
let address: string
let networkPassphrase: string

async function call(method: string, params: object = {}) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const body = await r.json()
  if (body.error) throw Error(body.error.message)
  return body.result
}

beforeEach(async () => {
  server = listen(await fixture(passphrase), 0)
  await once(server, 'listening')
  const binding = server.address()
  if (!binding || typeof binding === 'string') throw Error('Missing TCP address')
  url = 'http://127.0.0.1:' + binding.port
  client = new rpc.Server(url, { allowHttp: true })
  networkPassphrase = (await client.getNetwork()).passphrase
  expect(networkPassphrase).toBe(passphrase)
  expect(networkPassphrase).not.toBe(Networks.PUBLIC)
  key = Keypair.random()
  address = key.publicKey()
  await call('stuntnet_setBalance', { address, amount: '1000000000' })
})
afterEach(() => server.close())

async function build(op: xdr.Operation, sorobanData?: xdr.SorobanTransactionData) {
  const source = await client.getAccount(address)
  return new TransactionBuilder(source, { fee: '100', networkPassphrase, sorobanData })
    .addOperation(op).setTimeout(0).build()
}

async function send(op: xdr.Operation, data?: xdr.SorobanTransactionData) {
  const prepared = await client.prepareTransaction(await build(op, data))
  prepared.sign(key)
  const sent = await client.sendTransaction(prepared)
  expect(sent.status).toBe('PENDING')
  expect(sent.hash).toBe(Buffer.from(prepared.hash()).toString('hex'))
  const result = await client.getTransaction(sent.hash)
  if (result.status !== 'SUCCESS') throw Error(result.status)
  expect(result.resultXdr.result.type).toBe('txSuccess')
  return result
}

it('uploads, deploys, simulates and sends through the unmodified SDK', async () => {
  const initialSequence = BigInt((await client.getAccount(address)).sequenceNumber())
  const wasm = readFileSync(new URL('../core/test/add.wasm', import.meta.url))
  const upload = await send(Operation.uploadContractWasm({ wasm }))
  const wasmHash = scValToNative(upload.returnValue!)
  const deployment = await send(Operation.createCustomContract({ wasmHash, address: new Address(address) }))
  const contract = new Contract(scValToNative(deployment.returnValue!))
  const op = contract.call('add', xdr.ScVal.scvI32(2), xdr.ScVal.scvI32(3))
  const simulation = await client.simulateTransaction(await build(op))
  if (!rpc.Api.isSimulationSuccess(simulation)) throw Error('Simulation failed')
  expect(scValToNative(simulation.result!.retval)).toBe(5)
  const invoked = await send(op)
  expect(scValToNative(invoked.returnValue!)).toBe(5)
  expect((await client.getAccount(address)).sequenceNumber()).toBe(String(initialSequence + 3n))
  await call('stuntnet_reset')
  expect((await client.getTransaction(invoked.txHash)).status).toBe('NOT_FOUND')
})

it('applies TTL operations only on send and restores archived code', async () => {
  const wasm = readFileSync(new URL('../core/test/add.wasm', import.meta.url))
  const upload = await send(Operation.uploadContractWasm({ wasm }))
  const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: scValToNative(upload.returnValue!) }))
  const ttl = async () => (await client.getLedgerEntries(key)).entries[0]?.liveUntilLedgerSeq
  const ledger = (await client.getLatestLedger()).sequence
  const initial = (await ttl())!
  const op = Operation.extendFootprintTtl({ extendTo: initial - ledger + 100 })
  const data = new SorobanDataBuilder().setReadOnly([key]).build()
  await client.simulateTransaction(await build(op, data))
  expect(await ttl()).toBe(initial)
  await send(op, data)
  expect(await ttl()).toBe(initial + 100)
  await call('stuntnet_advance', { seconds: (initial + 101 - ledger) * 5 })
  const advanced = await client.getLatestLedger()
  expect(await call('getHealth')).toMatchObject({
    latestLedger: advanced.sequence, latestLedgerCloseTime: String(advanced.headerXdr.scpValue.closeTime)
  })
  expect(advanced.headerXdr.ledgerSeq).toBeGreaterThan(initial + 100)
  expect(await ttl()).toBeUndefined()
  await send(Operation.restoreFootprint(), new SorobanDataBuilder().setReadWrite([key]).build())
  expect(await ttl()).toBeGreaterThan(advanced.sequence)
})

it('records transfer events once, handles impersonation, pagination and reset', async () => {
  const token = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
  const other = Keypair.random().publicKey()
  await call('stuntnet_setBalance', { address: other, amount: '50000000' })
  await call('stuntnet_impersonate', { address: other })
  const op = new Contract(token).call('transfer', new Address(other).toScVal(), new Address(address).toScVal(),
    xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: 10n })))
  const raw = await build(op)
  const simulation = await client.simulateTransaction(raw)
  if (!rpc.Api.isSimulationSuccess(simulation)) throw Error('Transfer simulation failed')
  expect(simulation.result?.auth[0].credentials.type).toBe('sorobanCredentialsSourceAccount')
  const tx = rpc.assembleTransaction(raw, simulation).build()
  const startLedger = (await client.getHealth()).latestLedger
  const filters = [{ contractIds: [token] }]
  expect((await client.getEvents({ startLedger, filters })).events).toHaveLength(0)
  tx.sign(key)
  const sent = await client.sendTransaction(tx)
  expect((await client.sendTransaction(tx)).status).toBe('DUPLICATE')
  const page = await client.getEvents({ startLedger, filters })
  expect(page.events).toHaveLength(1)
  expect(page.events[0].txHash).toBe(sent.hash)
  const balance = new Contract(token).call('balance', new Address(other).toScVal())
  const result = await client.simulateTransaction(await build(balance))
  if (!rpc.Api.isSimulationSuccess(result)) throw Error('Balance simulation failed')
  expect(scValToNative(result.result!.retval)).toBe(49999990n)
  expect((await client.getEvents({ filters, cursor: page.cursor })).events).toHaveLength(0)
  await call('stuntnet_reset')
  expect((await client.getEvents({ startLedger, filters })).events).toHaveLength(0)
})

it('reports the contract that raised a simulation error', async () => {
  const op = new Contract(xlm).call('transfer', new Address(address).toScVal(), new Address(user).toScVal(),
    xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: 2000000000n })))
  const result = await call('simulateTransaction', { transaction: (await build(op)).toXdr() })
  expect(result.error).toBe('Error(Contract, #10)')
  expect(result.errorContract).toBe(xlm)
})

it('rejects a previously signed public transaction before execution', async () => {
  const path = new URL('../accuracy/mainnet.json.br', import.meta.url)
  const recorded = JSON.parse(brotliDecompressSync(readFileSync(path)).toString())
  const transaction = recorded.transactions[3].envelopeXdr
  const original = new Transaction(transaction, Networks.PUBLIC)
  expect(Keypair.fromPublicKey(original.source).verify(original.hash(), original.signatures[0].signature)).toBe(true)
  await call('stuntnet_impersonate', { address })
  for (const method of ['simulateTransaction', 'sendTransaction']) {
    await expect(call(method, { transaction })).rejects.toThrow(/Mainnet signature rejected/)
  }
})

it('refuses remote binds, cross-site access, classic operations and unknown methods', async () => {
  expect(() => checkHost('0.0.0.0')).toThrow(/loopback/)
  expect((await fetch(url, { method: 'POST', headers: { Origin: 'https://example.org' } })).status).toBe(403)
  const tx = await build(Operation.createAccount({ destination: Keypair.random().publicKey(), startingBalance: '5' }))
  await expect(call('sendTransaction', { transaction: tx.toXdr() })).rejects.toThrow(/Classic operations are not supported/)
  await expect(call('getTransactions')).rejects.toThrow(/Method not found/)
})

it.each([blend, user])('sends two transfers from %s while impersonating a contract wallet', async from => {
  await call('stuntnet_setBalance', { address: from, amount: '1000000000000' })
  await call('stuntnet_impersonate', { address: blend })
  const token = new Contract(xlm)
  const op = token.call('transfer', new Address(from).toScVal(), new Address(address).toScVal(),
    xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: 10n })))
  await send(op)
  await send(op)
  const result = await client.simulateTransaction(await build(token.call('balance', new Address(from).toScVal())))
  if (!rpc.Api.isSimulationSuccess(result)) throw Error('Balance simulation failed')
  expect(scValToNative(result.result!.retval)).toBe(999999999980n)
})

it('returns actionable balance and time validation errors', async () => {
  await expect(call('stuntnet_setBalance', { address, amount: '1' })).rejects.toThrow('minimum XLM reserve')
  await expect(call('stuntnet_setBalance', { address, asset: 'USDC', amount: '1' })).rejects.toThrow('contract')
  await expect(call('stuntnet_advance', { seconds: -5 })).rejects.toThrow('Invalid time increment')
})

it('reports invalid TTL requests without exposing decoder errors', async () => {
  const op = Operation.extendFootprintTtl({ extendTo: 2 ** 32 - 1 })
  const tx = await build(op, new SorobanDataBuilder().build())
  await expect(call('simulateTransaction', { transaction: tx.toXdr() })).rejects.toThrow('Invalid extension')
  await expect(call('getLedgerEntries', { keys: ['bad'] })).rejects.toThrow('Invalid parameters or unavailable ledger data')
})
