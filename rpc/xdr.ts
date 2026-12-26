import { hash, StrKey, xdr } from '@stellar/stellar-sdk'
import type { EngineResult, Session, State } from '@stuntnet/core'

export const encode = (v: xdr.XdrValue) => v.toXdr('base64')

// The SDK decodes both fields even for a simple sequence-number query.
// A local ledger has no consensus, coin supply or transaction set.
export function latest(session: Session) {
  const zero = new Uint8Array(32)
  const header = new xdr.LedgerHeader({
    ledgerSeq: session.ledger, ledgerVersion: session.protocol, previousLedgerHash: zero,
    scpValue: new xdr.StellarValue({
      txSetHash: zero, closeTime: BigInt(session.closeTime), upgrades: [],
      ext: xdr.StellarValueExt.stellarValueBasic(),
    }),
    txSetResultHash: zero, bucketListHash: zero, totalCoins: 0n, feePool: 0n,
    inflationSeq: 0, idPool: 0n, baseFee: 0, baseReserve: 0, maxTxSetSize: 0,
    skipList: [zero, zero, zero, zero], ext: xdr.LedgerHeaderExt.v0(),
  })
  const id = hash(header.toXdr())
  const meta = xdr.LedgerCloseMeta.v0(new xdr.LedgerCloseMetaV0({
    ledgerHeader: new xdr.LedgerHeaderHistoryEntry({
      hash: id, header, ext: xdr.LedgerHeaderHistoryEntryExt.v0(),
    }),
    txSet: new xdr.TransactionSet({ previousLedgerHash: zero, txs: [] }),
    txProcessing: [], upgradesProcessing: [], scpInfo: [],
  }))
  return {
    id: Buffer.from(id).toString('hex'), sequence: session.ledger, protocolVersion: session.protocol,
    closeTime: String(session.closeTime), headerXdr: encode(header), metadataXdr: encode(meta),
  }
}

export function ledgerEntries(state: State, sequences: Map<string, bigint>, ledger: number) {
  return Object.entries(state).flatMap(([key, pair]) => {
    if (!pair || (pair[1] !== null && pair[1] < ledger)) return []
    const entry = xdr.LedgerEntry.fromXdr(pair[0], 'base64')
    let data = entry.data
    if (data.type === 'account') {
      const address = StrKey.encodeEd25519PublicKey(data.account.accountId.ed25519.value)
      const seqNum = sequences.get(address)
      if (seqNum !== undefined) data = xdr.LedgerEntryData.account(new xdr.AccountEntry({ ...data.account, seqNum }))
    }
    return [{
      key, xdr: encode(data), extXdr: encode(entry.ext),
      lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq, liveUntilLedgerSeq: pair[1] ?? undefined,
    }]
  })
}

export function receipt(kind: string, output?: EngineResult) {
  const events = output?.events.map(v => xdr.ContractEvent.fromXdr(v, 'base64')) ?? []
  const returnValue = output?.ret ? xdr.ScVal.fromXdr(output.ret, 'base64') : xdr.ScVal.scvVoid()
  const ext = xdr.ExtensionPoint.v0()
  const meta = xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({
    ext, txChangesBefore: [], txChangesAfter: [], events: [],
    operations: [new xdr.OperationMetaV2({ ext, changes: [], events })],
    sorobanMeta: output ? new xdr.SorobanTransactionMetaV2({
      ext: xdr.SorobanTransactionMetaExt.v0(), returnValue,
    }) : null,
    diagnosticEvents: output?.diagnostics.map(v => xdr.DiagnosticEvent.fromXdr(v, 'base64')) ?? [],
  }))
  const op = xdr.OperationResultTr
  let result: xdr.OperationResultTr
  if (kind === 'extendFootprintTtl') {
    result = op.extendFootprintTtl(xdr.ExtendFootprintTtlResult.extendFootprintTtlSuccess())
  } else if (kind === 'restoreFootprint') {
    result = op.restoreFootprint(xdr.RestoreFootprintResult.restoreFootprintSuccess())
  } else {
    const preimage = new xdr.InvokeHostFunctionSuccessPreImage({ returnValue, events })
    result = op.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(hash(preimage.toXdr())))
  }
  const txResult = new xdr.TransactionResult({
    feeCharged: 0n, result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(result)]),
    ext: xdr.TransactionResultExt.v0(),
  })
  return {
    resultXdr: encode(txResult), resultMetaXdr: encode(meta), diagnosticEventsXdr: output?.diagnostics ?? [],
    events: { contractEventsXdr: [output?.events ?? []], transactionEventsXdr: [] },
  }
}
