import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { restoreCode } from './code.ts'
import { Session } from '../session.ts'
import { networkId } from '../state.ts'
import type { Ledger, State } from '../types.ts'

export const user = 'GDPKM5P4633CMSVDTPQAS327D5UBSMHLE3STM7J6S5F3SPADB5DLXSQX'
export const snapshot = JSON.parse(gunzipSync(readFileSync(new URL('./swap.json.gz', import.meta.url))).toString())
await restoreCode(snapshot.base)
export async function fixture(passphrase?: string, budget?: Ledger['budget']) {
  const { seq, protocol, time, reserve, temp, persistent, max } = snapshot
  const ledger: Ledger = { seq, protocol, time, reserve, temp, persistent, max, network: networkId('mainnet', passphrase) }
  return new Session('mainnet', { ...ledger, budget }, async keys => {
    const base: State = Object.fromEntries(keys.map(k => [k, snapshot.base[k] ?? null]))
    return { base, seq }
  })
}
