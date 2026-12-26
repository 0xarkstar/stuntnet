import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { brotliDecompressSync } from 'node:zlib'
import { networkSettings } from '../core/state.ts'
import { restoreCode } from '../core/test/code.ts'
import { compare } from './compare.mjs'

const fixture = readFileSync(new URL('./mainnet.json.br', import.meta.url))
assert(fixture.length < 3_000_000)
const sample = JSON.parse(brotliDecompressSync(fixture))
assert.equal(sample.transactions.length, 50)
// Both samples predate the same network snapshot. Its budget settings
// were last modified before the earliest call in either sample.
const regression = JSON.parse(brotliDecompressSync(readFileSync(new URL('./budget.json.br', import.meta.url))))
assert.deepEqual(regression.transactions.map(row => row.txHash), [
  'f216327f4a936f3150dba6a24bfa980222db50a9ebd95bafbaecd8dea60ea29f'
])
const { budget } = await networkSettings(async keys => {
  assert.deepEqual([...keys].sort(), Object.keys(regression.settings.base).sort())
  return regression.settings
})
await restoreCode(sample.entries)
await restoreCode(regression.entries)
await compare({ ...sample, budget })
await compare({ ...regression, budget })
