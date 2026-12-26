import { extractBaseAddress, Keypair, Networks, rpc, StrKey, Transaction, xdr } from '@stellar/stellar-sdk'
import type { EngineResult, Session } from '@stuntnet/core'
import { encode, latest, ledgerEntries, receipt } from './xdr.ts'

export const passphrase = 'Stuntnet Local Network'
export class RpcError extends Error {
  constructor(message: string, readonly code = -32602) { super(message) }
}

type Params = Record<string, unknown>

function string(value: unknown) {
  if (typeof value !== 'string') throw new RpcError('Expected a string')
  return value
}

function address(value: unknown) {
  const id = string(value)
  if (!StrKey.isValidEd25519PublicKey(id) && !StrKey.isValidContract(id)) {
    throw new RpcError('Expected a G or C address')
  }
  return id
}

// Envelopes have no network field. Verify every supplied signature, including
// during impersonation. Local unsigned requests need no signing key.
function parseEnvelope(encoded: string) {
  const envelope = xdr.TransactionEnvelope.fromXdr(encoded, 'base64')
  if (envelope.type !== 'envelopeTypeTx') throw new RpcError('Only local v1 envelopes are supported. Mainnet signatures are rejected.')
  const tx = new Transaction(envelope, passphrase)
  const signer = Keypair.fromPublicKey(extractBaseAddress(tx.source))
  for (const { signature } of tx.signatures) {
    if (signer.verify(tx.hash(), signature)) continue
    if (signer.verify(new Transaction(envelope, Networks.PUBLIC).hash(), signature)) {
      throw new RpcError('Mainnet signature rejected. Use the local passphrase from getNetwork.')
    }
    throw new RpcError('Expected a source signature for Stuntnet. Mainnet signatures are not supported.')
  }
  if (tx.operations.length !== 1) throw new RpcError('Only one Soroban operation is supported')
  return { tx, hash: Buffer.from(tx.hash()).toString('hex'), ext: envelope.v1.tx.ext }
}

function matches(event: rpc.Api.RawEventResponse, filter: rpc.Api.EventFilter) {
  return (!filter.type || filter.type === event.type)
    && (!filter.contractIds?.length || filter.contractIds.includes(event.contractId))
    && (!filter.topics?.length || filter.topics.some(pattern =>
      pattern.length === event.topic?.length && pattern.every((v, i) => v === '*' || v === event.topic?.[i])))
}

export function service(session: Session) {
  const oldestLedger = session.ledger
  const oldestLedgerCloseTime = String(session.closeTime)
  const transactions = new Map<string, rpc.Api.RawTransactionInfo>()
  const events: rpc.Api.RawEventResponse[] = []
  const sequences = new Map<string, bigint>()
  let impersonated: string | undefined
  let applicationOrder = 0

  async function transact(encoded: string, commit: boolean) {
    const { tx, hash, ext } = parseEnvelope(encoded)
    const latestLedger = session.ledger
    const sent = { hash, latestLedger, latestLedgerCloseTime: String(session.closeTime) }
    if (commit && transactions.has(hash)) return { ...sent, status: 'DUPLICATE' }
    const op = tx.operations[0]
    let output: EngineResult | undefined
    let transactionData: xdr.SorobanTransactionData
    if (op.type === 'invokeHostFunction') {
      output = await session.execute(encode(op.func), impersonated ?? extractBaseAddress(op.source ?? tx.source), commit)
      if (output.error || !output.resources) {
        const error = output.error ?? 'Missing invocation resources'
        if (commit) throw new RpcError(error, -32000)
        const { errorContract, errorName, diagnostics } = output
        return { latestLedger, error, errorContract, errorName, events: diagnostics }
      }
      transactionData = new xdr.SorobanTransactionData({
        ext: output.restored?.length ? xdr.SorobanTransactionDataExt.resourceExt(
          new xdr.SorobanResourcesExtV0({ archivedSorobanEntries: output.restored })
        ) : xdr.SorobanTransactionDataExt.v0(),
        resourceFee: 0n,
        resources: xdr.SorobanResources.fromXdr(output.resources, 'base64'),
      })
    } else if (op.type === 'extendFootprintTtl' || op.type === 'restoreFootprint') {
      if (ext.type !== 'sorobanData') throw new RpcError('Missing footprint')
      transactionData = ext.sorobanData
      const { readOnly, readWrite } = transactionData.resources.footprint
      const restore = op.type === 'restoreFootprint'
      if (restore ? readOnly.length : readWrite.length) throw new RpcError('Wrong footprint access')
      await session.ttl((restore ? readWrite : readOnly).map(encode), restore ? 'restore' : op.extendTo, commit)
    } else {
      throw new RpcError('Classic operations are not supported. Use stuntnet_setBalance to fund accounts.')
    }
    if (!commit) return {
      latestLedger, transactionData: encode(transactionData), minResourceFee: '0',
      events: output?.diagnostics ?? [], results: output ? [{ auth: output.auths, xdr: output.ret }] : [],
      cost: { cpuInsns: String(output?.cpu ?? 0), memBytes: String(output?.memory ?? 0) },
    }
    applicationOrder++
    transactions.set(hash, {
      status: rpc.Api.GetTransactionStatus.SUCCESS, ledger: latestLedger, createdAt: session.closeTime, applicationOrder,
      feeBump: false, txHash: hash, envelopeXdr: encoded, ...receipt(op.type, output),
    })
    sequences.set(extractBaseAddress(tx.source), BigInt(tx.sequence))
    for (const item of output?.events ?? []) {
      const event = xdr.ContractEvent.fromXdr(item, 'base64')
      if (event.type.name === 'diagnostic') continue
      events.push({
        id: String(events.length + 1), ledger: latestLedger, txHash: hash,
        transactionIndex: applicationOrder, operationIndex: 0, inSuccessfulContractCall: true,
        ledgerClosedAt: new Date(session.closeTime * 1000).toISOString(),
        contractId: event.contractId ? StrKey.encodeContract(event.contractId.value) : '',
        type: event.type.name, topic: event.body.v0.topics.map(encode), value: encode(event.body.v0.data),
      })
    }
    return { ...sent, status: 'PENDING' }
  }

  return async (method: string, params: Params) => {
    const latestLedger = session.ledger
    const range = { latestLedger, oldestLedger, oldestLedgerCloseTime, latestLedgerCloseTime: String(session.closeTime) }
    switch (method) {
      case 'getNetwork': return { passphrase, protocolVersion: session.protocol }
      case 'getHealth': return { status: 'healthy', oldestLedger, latestLedger, ledgerRetentionWindow: latestLedger - oldestLedger + 1 }
      case 'getLatestLedger': return latest(session)
      case 'getLedgerEntries': {
        if (!Array.isArray(params.keys)) throw new RpcError('Expected ledger keys')
        const keys = params.keys.map(v => encode(xdr.LedgerKey.fromXdr(string(v), 'base64')))
        return { latestLedger, entries: ledgerEntries(await session.getEntries(keys), sequences, latestLedger) }
      }
      case 'simulateTransaction':
      case 'sendTransaction': return transact(string(params.transaction), method === 'sendTransaction')
      case 'getTransaction': {
        const txHash = string(params.hash)
        const tx = transactions.get(txHash)
        return tx ? { ...range, ...tx, createdAt: String(tx.createdAt) } : { ...range, txHash, status: 'NOT_FOUND' }
      }
      case 'getEvents': {
        const { filters = [], pagination = {}, startLedger = oldestLedger, endLedger = latestLedger + 1 } = params
        const { cursor = '0', limit = 100 } = pagination as { cursor?: string, limit?: number }
        if (!Array.isArray(filters) || typeof startLedger !== 'number' || typeof endLedger !== 'number'
          || !Number.isSafeInteger(limit) || limit < 1 || !/^\d+$/.test(string(cursor))) throw new RpcError('Invalid event query')
        const page = events.slice(Number(cursor)).filter(e => e.ledger >= startLedger && e.ledger < endLedger
          && (!filters.length || filters.some(f => matches(e, f)))).slice(0, limit)
        return { ...range, cursor: page.at(-1)?.id ?? cursor, events: page }
      }
      case 'stuntnet_impersonate':
        impersonated = params.address === null ? undefined : address(params.address)
        return { address: impersonated ?? null }
      case 'stuntnet_setBalance': {
        const { amount, asset = 'XLM' } = params
        if (!(typeof amount === 'string' && /^\d{1,39}$/.test(amount)) && !Number.isSafeInteger(amount)) {
          throw new RpcError('Expected an integer amount in base units')
        }
        await session.setBalance(string(asset), address(params.address), BigInt(String(amount)))
        return true
      }
      case 'stuntnet_advance':
        if (typeof params.seconds !== 'number') throw new RpcError('Expected seconds')
        session.advance(params.seconds)
        if (latestLedger !== session.ledger) applicationOrder = 0
        return { ledger: session.ledger, closeTime: session.closeTime }
      case 'stuntnet_reset':
        session.reset()
        applicationOrder = 0
        transactions.clear()
        sequences.clear()
        events.length = 0
        impersonated = undefined
        return true
      default: throw new RpcError('Method not found', -32601)
    }
  }
}
