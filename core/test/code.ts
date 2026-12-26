import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hash, xdr } from '@stellar/stellar-sdk'
import { enc, reader } from '../state.ts'
import type { State } from '../types.ts'

const cache = new URL('../../target/contracts/', import.meta.url)
export const isCode = (key: string) => xdr.LedgerKey.fromXDR(key, 'base64').type === 'contractCode'

export function withCode(data: xdr.LedgerEntryData, code: Uint8Array) {
  if (data.type !== 'contractCode') throw Error('Expected contract code')
  return xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({ ...data.contractCode, code }))
}

// Keep the historical cost inputs, ledger and TTL. Fetch just the missing WASM.
export async function codes(entries: Record<string, unknown>) {
  const keys = Object.keys(entries).filter(k => entries[k] && isCode(k))
  const result = new Map<string, Uint8Array>()
  const digest = (key: string) => Buffer.from(key, 'base64').subarray(4).toString('hex')
  const file = (key: string) => new URL(digest(key) + '.wasm', cache)
  const missing = keys.filter(k => !existsSync(file(k)))
  const remote = new Map<string, Uint8Array>()
  if (missing.length) {
    const response = await reader('mainnet')('getLedgerEntries', { keys: missing })
    for (const row of response.entries ?? []) {
      const data = xdr.LedgerEntryData.fromXDR(row.xdr, 'base64')
      if (data.type === 'contractCode') remote.set(row.key, data.contractCode.code)
    }
    mkdirSync(cache, { recursive: true })
  }
  for (const key of keys) {
    const code = missing.includes(key) ? remote.get(key) : readFileSync(file(key))
    if (!code) throw Error('Missing contract code for ' + digest(key))
    if (Buffer.from(hash(code)).toString('hex') !== digest(key)) throw Error('Wrong code for ' + digest(key))
    if (missing.includes(key)) {
      const tmp = new URL(crypto.randomUUID(), cache)
      writeFileSync(tmp, code)
      renameSync(tmp, file(key))
    }
    result.set(key, code)
  }
  return result
}

export async function restoreCode(entries: State) {
  for (const [key, code] of await codes(entries)) {
    const pair = entries[key]!
    const entry = xdr.LedgerEntry.fromXDR(pair[0], 'base64')
    pair[0] = enc(new xdr.LedgerEntry({ ...entry, data: withCode(entry.data, code) }))
  }
}
