import { Networks, xdr } from '@stellar/stellar-sdk'
import { codes, withCode } from '../../core/test/code.ts'

export function replace(xdrData: string, code: Uint8Array) {
  return withCode(xdr.LedgerEntryData.fromXDR(xdrData, 'base64'), code).toXDR('base64')
}

export async function restore(entries: Record<string, { xdr: string }>) {
  for (const [key, code] of await codes(entries)) {
    entries[key].xdr = replace(entries[key].xdr, code)
  }
}

type Head = { sequence: number, closeTime: string, protocolVersion: number }

export function answer(method: string, head: Head, entries: unknown[], latestLedger = head.sequence) {
  switch (method) {
    case 'getHealth': return { status: 'healthy', latestLedger, latestLedgerCloseTime: head.closeTime }
    case 'getNetwork': return { passphrase: Networks.PUBLIC, protocolVersion: head.protocolVersion }
    case 'getLedgerEntries': return { entries, latestLedger }
    default: throw Error('Unexpected request: ' + method)
  }
}
