import assert from 'node:assert/strict'
import { hash, Networks, TransactionBuilder, xdr } from '@stellar/stellar-sdk'
import { invoke } from '../core/wasm.ts'

export const encode = value => value.toXDR('base64')
export const decode = (type, bytes) => xdr[type].fromXDR(bytes, 'base64')
const digest = bytes => Buffer.from(hash(bytes)).toString('base64')
const network = digest(Buffer.from(Networks.PUBLIC))
const keyHash = key => hash(Buffer.from(key, 'base64'))
const ttlKey = key => encode(xdr.LedgerKey.ttl(new xdr.LedgerKeyTtl({ keyHash: keyHash(key) })))

export function transaction(row) {
  const envelope = decode('TransactionEnvelope', row.envelopeXdr)
  return (envelope.v1 ?? envelope.feeBump?.tx.innerTx.v1)?.tx
}

export function entryKey({ data }) {
  if (data.contractData) return encode(xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData(data.contractData)))
  if (data.contractCode) return encode(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode(data.contractCode)))
  if (data.trustLine) return encode(xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine(data.trustLine)))
  if (data.account) return encode(xdr.LedgerKey.account(new xdr.LedgerKeyAccount(data.account)))
  if (data.ttl) return encode(xdr.LedgerKey.ttl(new xdr.LedgerKeyTtl(data.ttl)))
  throw Error('Unexpected ledger entry type ' + data.type)
}

function reconstruct(row, { headers, entries, history, ttl, budget }) {
  const parsed = TransactionBuilder.fromXDR(row.envelopeXdr, Networks.PUBLIC)
  assert.equal(Buffer.from(parsed.hash()).toString('hex'), row.txHash)
  const header = decode('LedgerHeaderHistoryEntry', headers[row.ledger]).header
  assert.equal(header.ledgerSeq, row.ledger)
  const index = Buffer.alloc(8)
  index.writeBigUInt64BE(BigInt(row.applicationOrder - 1))
  const seed = digest(Buffer.concat([header.scpValue.txSetHash.value, index]))
  const tx = transaction(row)
  const [op] = tx.operations
  const inv = op.body.invokeHostFunctionOp
  const source = op.sourceAccount ?? tx.sourceAccount
  const { readOnly, readWrite } = tx.ext.sorobanData.resources.footprint
  const meta = decode('TransactionMeta', row.resultMetaXdr).v4
  const before = {}, after = {}, archived = new Set()
  for (const change of meta.operations[0].changes) {
    if (change.state) {
      before[entryKey(change.state)] = change.state
    } else if (change.removed) {
      after[encode(change.removed)] = null
    } else {
      const entry = change.created ?? change.updated ?? change.restored
      const key = entryKey(entry)
      if (change.created) before[key] = null
      if (change.restored && !entry.data.ttl) {
        before[key] = entry
        archived.add(key)
      }
      after[key] = encode(entry)
    }
  }

  const base = {}
  for (const key of [...readOnly, ...readWrite].map(encode)) {
    assert(Object.hasOwn(entries, key), 'Incomplete footprint')
    let value = entries[key]?.[0]
    if (key in before) value = before[key] && encode(before[key])
    const prior = history[row.txHash] ?? {}
    if (key in prior) value = prior[key]
    const live = before[ttlKey(key)]?.data.ttl.liveUntilLedgerSeq ?? entries[key]?.[1] ?? null
    // Represent archived data as expired so the host performs the restore.
    base[key] = value ? [value, archived.has(key) ? row.ledger - 1 : live] : null
  }
  const input = {
    network, seed, base, overlay: {}, budget, ...ttl,
    seq: row.ledger, protocol: header.ledgerVersion, reserve: header.baseReserve,
    time: Number(header.scpValue.closeTime),
    src: encode(xdr.PublicKey.publicKeyTypeEd25519(source.ed25519 ?? source.med25519.ed25519)),
    hf: encode(inv.hostFunction), auth: inv.auth.map(encode),
  }
  return { input, writable: readWrite.map(encode), after, ret: encode(meta.sorobanMeta.returnValue) }
}

// The host returns TTL deltas separately. Model Core's final ledger entries.
function changedEntries({ writes, ttl }, { base, seq }, writable) {
  const actual = {}
  // Enforced execution emits all declared writable entries. Recording
  // can narrow an unchanged write to a read, e.g. a repeated price update.
  const declared = Object.fromEntries(writable.map(key => [key, base[key]]))
  for (const [key, pair] of Object.entries({ ...declared, ...writes })) {
    if (pair) {
      const entry = decode('LedgerEntry', pair[0])
      actual[key] = encode(new xdr.LedgerEntry({ ...entry, lastModifiedLedgerSeq: seq }))
    } else if (base[key]) {
      actual[key] = null
      if (base[key][1] !== null) actual[ttlKey(key)] = null
    }
  }
  for (const [key, liveUntilLedgerSeq] of Object.entries(ttl)) {
    if (actual[key] === null) continue
    const data = xdr.LedgerEntryData.ttl(new xdr.TtlEntry({ keyHash: keyHash(key), liveUntilLedgerSeq }))
    actual[ttlKey(key)] = encode(new xdr.LedgerEntry({
      lastModifiedLedgerSeq: seq, data, ext: xdr.LedgerEntryExt.v0(),
    }))
  }
  return actual
}

export async function compare(sample) {
  const total = sample.transactions.length
  assert(total > 0 && new Set(sample.transactions.map(t => t.txHash)).size === total)
  let returns = 0, changes = 0, keys = 0
  for (const row of sample.transactions) {
    const { input, writable, after, ret } = reconstruct(row, sample)
    keys += Object.keys(after).length
    const out = await invoke(input)
    if (out.error || out.miss?.length) {
      console.error(row.txHash, out.error?.split('\n')[0] ?? 'incomplete footprint', {
        instructions: out.cpu, memory: out.memory
      })
      continue
    }
    if (out.ret === ret) returns++
    else console.error(row.txHash, 'return value differs')
    const actual = changedEntries(out, input, writable)
    const all = new Set([...Object.keys(actual), ...Object.keys(after)])
    const diff = [...all].filter(k => actual[k] !== after[k])
    if (!diff.length) changes++
    else console.error(row.txHash, 'different keys', diff)
  }
  console.log(`Return values ${returns}/${total}, entry sets ${changes}/${total} (${keys} expected keys)`)
  if (returns !== total || changes !== total) process.exitCode = 1
}
