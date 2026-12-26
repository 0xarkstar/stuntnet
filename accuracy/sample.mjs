import assert from 'node:assert/strict'
import { Networks, TransactionBuilder } from '@stellar/stellar-sdk'
import { pin } from '../core/state.ts'
import { compare, decode, encode, entryKey, transaction } from './compare.mjs'

async function readLedger(sequence) {
  const response = await fetch('https://mainnet.sorobanrpc.com', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'getLedgers',
      params: { startLedger: sequence, pagination: { limit: 1 } }
    }),
    signal: AbortSignal.timeout(30000)
  })
  if (!response.ok) throw Error('getLedgers HTTP ' + response.status)
  const [row] = (await response.json()).result?.ledgers ?? []
  assert.equal(row?.sequence, sequence)
  return decode('LedgerCloseMeta', row.metadataXdr).v2
}

// Match the unordered envelopes to their application order by outer hash.
function candidates(meta) {
  const invocations = new Map()
  for (const phase of meta.txSet.v1TxSet.phases) {
    for (const envelope of phase.parallelTxsComponent?.executionStages.flat(2) ?? []) {
      const tx = (envelope.v1 ?? envelope.feeBump?.tx.innerTx.v1)?.tx
      const call = tx?.operations[0].body.invokeHostFunctionOp?.hostFunction.invokeContract
      if (!call) continue
      const envelopeXdr = encode(envelope)
      const hash = TransactionBuilder.fromXDR(envelopeXdr, Networks.PUBLIC).hash()
      invocations.set(Buffer.from(hash).toString('hex'), { envelopeXdr, contract: encode(call.contractAddress) })
    }
  }
  const rows = []
  for (const [index, { result, txApplyProcessing }] of meta.txProcessing.entries()) {
    if (!['txSuccess', 'txFeeBumpInnerSuccess'].includes(result.result.result.type)) continue
    const txHash = Buffer.from(result.transactionHash.value).toString('hex')
    const row = invocations.get(txHash)
    if (!row) continue
    rows.push({
      ...row, txHash, ledger: meta.ledgerHeader.header.ledgerSeq,
      applicationOrder: index + 1, resultMetaXdr: encode(txApplyProcessing)
    })
  }
  return rows
}

// Before-images in later operations can recover read-only data that has drifted.
async function priorValues(transactions, ledgers, entries) {
  const history = {}
  const waiting = new Map()
  let last = 0
  for (const row of transactions) {
    const prior = history[row.txHash] = {}
    const pre = decode('TransactionMeta', row.resultMetaXdr).v4.txChangesBefore
    for (const key of transaction(row).ext.sorobanData.resources.footprint.readOnly) {
      const id = encode(key)
      const value = entries[id]
      if (!value) continue
      const modified = decode('LedgerEntry', value[0]).lastModifiedLedgerSeq
      if (modified < row.ledger) continue
      const change = pre.findLast(c => c.updated?.data.account && entryKey(c.updated) === id)
      if (change) prior[id] = encode(change.updated)
      else if (key.contractData || key.trustLine) {
        last = Math.max(last, modified)
        if (!waiting.has(id)) waiting.set(id, [])
        waiting.get(id).push(row)
      }
    }
  }
  const first = Math.min(...transactions.map(row => row.ledger))
  for (let seq = first; seq <= last && waiting.size; seq++) {
    const meta = ledgers.get(seq) ?? await readLedger(seq)
    for (const [index, tx] of meta.txProcessing.entries()) {
      for (const op of tx.txApplyProcessing.v4?.operations ?? []) {
        for (const c of op.changes) {
          const entry = c.state ?? c.created
          if (!entry?.data.contractData && !entry?.data.trustLine) continue
          const key = entryKey(entry)
          const pending = waiting.get(key)
          if (!pending) continue
          const future = pending.filter(row => {
            if (seq < row.ledger || (seq === row.ledger && index + 1 <= row.applicationOrder)) return true
            history[row.txHash][key] = c.state ? encode(c.state) : null
            return false
          })
          if (future.length) waiting.set(key, future)
          else waiting.delete(key)
        }
      }
    }
  }
  return history
}

const { ledger, fetchState } = await pin({ network: 'mainnet' })
const ledgers = new Map(), headers = {}, counts = new Map(), selected = []
for (let seq = ledger.seq - 2; seq <= ledger.seq; seq++) {
  const meta = await readLedger(seq)
  ledgers.set(seq, meta)
  headers[seq] = encode(meta.ledgerHeader)
  for (const row of candidates(meta)) {
    row.rank = counts.get(row.contract) ?? 0
    counts.set(row.contract, row.rank + 1)
    selected.push(row)
  }
}
const transactions = selected.sort((a, b) => a.rank - b.rank).slice(0, 50)
console.log('Ledgers', ledger.seq - 2, 'to', ledger.seq, 'contracts', new Set(transactions.map(t => t.contract)).size)
const keys = [...new Set(transactions.flatMap(row => {
  const { readOnly, readWrite } = transaction(row).ext.sorobanData.resources.footprint
  return [...readOnly, ...readWrite].map(encode)
}))]
const entries = {}
for (let i = 0; i < keys.length; i += 200) {
  const { base } = await fetchState(keys.slice(i, i + 200))
  Object.assign(entries, base)
}
const history = await priorValues(transactions, ledgers, entries)
const { max, temp, persistent, budget } = ledger
await compare({ transactions, headers, entries, history, budget, ttl: { max, temp, persistent } })
