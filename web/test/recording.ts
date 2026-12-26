import { xdr } from '@stellar/stellar-sdk'
import { codes, withCode } from '../../core/test/code.ts'

export function replace(xdrData: string, code: Uint8Array) {
  return withCode(xdr.LedgerEntryData.fromXDR(xdrData, 'base64'), code).toXDR('base64')
}

export async function restore(entries: Record<string, { xdr: string }>) {
  for (const [key, code] of await codes(entries)) {
    entries[key].xdr = replace(entries[key].xdr, code)
  }
}
