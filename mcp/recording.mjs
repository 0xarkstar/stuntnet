// Preload in both the test and its child. The asset and account entries
// have no Wasm dependencies, so even a clean runner needs no RPC access.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { Networks } from '@stellar/stellar-sdk'

const { head, entries } = JSON.parse(gunzipSync(readFileSync(new URL('../web/test/state.json.gz', import.meta.url))))
globalThis.fetch = async (_, init) => {
  const { method, params, id } = JSON.parse(init.body)
  const answer = result => Response.json({ jsonrpc: '2.0', id, result })
  if (method === 'getHealth') return answer({
    status: 'healthy', latestLedger: head.sequence, latestLedgerCloseTime: head.closeTime
  })
  if (method === 'getNetwork') return answer({ passphrase: Networks.PUBLIC, protocolVersion: head.protocolVersion })
  if (method !== 'getLedgerEntries') throw Error('Unexpected request')
  const found = params.keys.map(key => entries[key]).filter(Boolean)
  return answer({ entries: found, latestLedger: head.sequence })
}
