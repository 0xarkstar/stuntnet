import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import test from 'node:test'
import { gzipSync, gunzipSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { catalog, importWorld, pool, replay, usdc, xlm } from '@stuntnet/core'
import { Bench } from '../shared/bench.ts'
import './recording.mjs'

test('rehearse in the packed server, reopen in the workbench and replay offline', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'stuntnet-test-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  execFileSync('tar', ['-xzf', resolve('web/dist/mcp.tgz'), '-C', cwd])
  const client = new Client({ name: 'test', version: '1' })
  t.after(() => client.close())
  await client.connect(new StdioClientTransport({
    command: process.execPath, cwd,
    args: ['--import', resolve('mcp/recording.mjs'), 'package/bin/stuntnet.mjs']
  }))
  const prompt = await client.getPrompt({ name: 'rehearse', arguments: { path: 'contract' } })
  assert.match(prompt.messages[0].content.text, /dust/)
  const tools = await client.listTools()
  assert.ok(tools.tools.find(tool => tool.name === 'call').inputSchema.properties.args)
  async function tool(name, args = {}) {
    const r = await client.callTool({ name, arguments: args })
    assert.ok(!r.isError, r.content[0].text.slice(0, 200))
    return JSON.parse(r.content[0].text)
  }
  const { accounts: [as] } = await tool('catalog')
  const cold = await Promise.all(['USDC', 'XLM'].map(asset => tool('balance', { asset, address: as })))
  assert.deepEqual(cold.map(r => r.status), ['accepted', 'accepted'])
  const path = resolve('core/test/nested.wasm')
  assert.ok((await tool('inspect', { path })).functions.some(f => f.name === '__constructor'))
  const bad = await tool('deploy', { as, path, args: [xlm, 'pass'] })
  assert.equal(bad.status, 'refused')
  assert.equal(bad.errorContract, xlm)
  const deployed = await tool('deploy', { as, path, label: 'With timeout', args: { asset: xlm, mode: 'ok' } })
  assert.equal(deployed.status, 'accepted')
  const contract = deployed.value
  const reason = '<a>check the failure</a>'
  const failed = await tool('call', { as, contract, fn: 'caught', args: [xlm], reason, expect: 'refused' })
  assert.equal(failed.errorName, 'RequestTimedOut')
  assert.equal(failed.errorContract, contract)
  assert.equal(failed.metExpectation, true)
  assert.equal(failed.diagnostics, undefined)

  const balance = { asset: 'XLM', address: as }
  const before = await tool('balance', balance)
  const amount = '9007199254740993'
  const changed = await tool('set_balance', { ...balance, amount, mainnet: true })
  assert.equal(changed.value, amount)
  assert.equal(changed.mainnet.raw, before.value)
  const transfer = await tool('call', { as, contract: 'xlm', fn: 'transfer',
    args: { from: as, to: contract, amount: '10000000' }, expect: 'accepted', mainnet: true })
  assert.equal(transfer.status, 'accepted')
  assert.equal(transfer.changes.find(c => c.address === as).raw.delta, '-10000000')
  assert.equal(transfer.changes.find(c => c.address === as).mainnet.raw, before.value)
  const undo = await tool('control', { action: 'undo' })
  assert.equal(undo.undone.fn, 'transfer')
  assert.equal((await tool('balance', balance)).value, amount)
  await tool('control', { action: 'advance', seconds: 60 })
  await tool('control', { action: 'reset' })

  const removed = await client.callTool({ name: 'call', arguments: { as, contract, fn: 'caught', args: [xlm] } })
  assert.ok(removed.isError)
  assert.match(removed.content[0].text, /not on this copy.*reset/i)

  const next = await tool('deploy', { as, args: {}, path: resolve('core/test/add.wasm') })
  assert.equal(next.status, 'accepted')
  assert.ok((await tool('inspect', { contract: next.value })).value.some(f => f.name === 'add'))
  const call = { as, contract: next.value, fn: 'add', args: [20, 22] }
  assert.equal((await tool('call', call)).value, 42)
  for (const invalid of [{ fn: 'missing' }, { args: ['20', '22'] }]) {
    const r = await client.callTool({ name: 'call', arguments: { ...call, ...invalid, expect: 'refused' } })
    assert.equal(r.isError, true)
  }
  const heading = { title: 'Two builds', finding: 'One refused call', untested: 'Larger inputs' }
  assert.ok((await client.callTool({ name: 'handover', arguments: { ...heading, title: 'x'.repeat(91) } })).isError)
  const { link, refused } = await tool('handover', heading)
  assert.equal(refused, 2)
  const encoded = new URL(link).hash.slice(3)
  const bench = await Bench.open(encoded)
  assert.equal((await bench.story()).outcome.value, '42')
  const report = bench.session.report
  assert.equal(report.title, heading.title)
  assert.equal(report.untested, heading.untested)
  assert.equal(report.steps[5].label, 'With timeout')
  assert.equal(report.steps[14].label, 'add.wasm')
  assert.equal(report.steps[6].reason, reason)
  assert.equal(report.steps[6].expect, 'refused')
  assert.deepEqual(report.steps.map(s => s.input.kind), [
    'catalog', 'balance', 'balance', 'inspectWasm', 'deploy', 'deploy', 'call', 'balance', 'setBalance', 'call', 'undo', 'balance', 'advance',
    'reset', 'deploy', 'inspect', 'call'
  ])
  const offline = globalThis.fetch
  globalThis.fetch = () => { throw Error('Replay must use recorded entries') }
  const results = await replay(report)
  assert.deepEqual(results.filter(r => !r.same), [])
  assert.equal(results.length, report.steps.length)
  report.steps.at(-1).outcome.value = 41
  assert.equal((await replay(report)).at(-1).why, 'Different value')
  const world = JSON.parse(gunzipSync(Buffer.from(encoded, 'base64url')))
  assert.ok(!JSON.stringify(world).includes(path))
  globalThis.fetch = offline
  delete world.report.untested
  world.report.title = 'x'.repeat(120)
  assert.equal((await importWorld(gzipSync(JSON.stringify(world)).toString('base64url'))).report.title, world.report.title)
  world.report.steps[0].reason = 'x'.repeat(501)
  await assert.rejects(importWorld(gzipSync(JSON.stringify(world)).toString('base64url')))

  const large = 'x'.repeat(501)
  assert.ok((await client.callTool({ name: 'call', arguments: { ...call, reason: large } })).isError)
  await tool('control', { action: 'undo' })
  const undoDeploy = await tool('control', { action: 'undo' })
  assert.equal(undoDeploy.undone.contract, next.value)
  for (const request of [
    { name: 'call', arguments: call },
    { name: 'inspect', arguments: { contract: next.value } },
    { name: 'balance', arguments: { asset: next.value, address: as } },
    { name: 'balance', arguments: { asset: 'XLM', address: next.value } },
    { name: 'balance', arguments: { pairs: [balance, { asset: next.value, address: as }] } }
  ]) {
    const gone = await client.callTool(request)
    assert.ok(gone.isError, request.name)
    assert.match(gone.content[0].text, /not on this copy.*undo.*deploy it again/i)
  }
  const pairs = [as, pool].flatMap(address => ['USDC', 'XLM'].map(asset => ({ address, asset })))
  const batch = await tool('balance', { pairs, mainnet: true })
  assert.deepEqual(batch.map(r => r.symbol), ['USDC', 'XLM', 'USDC', 'XLM'])
  assert.equal(batch[1].value, before.value)
  assert.equal(batch[1].mainnet.raw, before.value)
  const pairCopy = await tool('handover', heading)
  const paired = (await importWorld(new URL(pairCopy.link).hash.slice(3))).report
  assert.deepEqual((await replay(paired)).filter(r => !r.same), [])
  assert.equal(paired.steps.length, report.steps.length + 6)
  // Incompressible notes exercise the browser file fallback.
  for (let n = 0; n < 80; n++) {
    await tool('control', { action: 'undo', reason: Buffer.from(crypto.getRandomValues(new Uint8Array(360))).toString('hex').slice(0, 500) })
  }
  const saved = await tool('handover', heading)
  assert.equal(new URL(saved.link).hash, '#workbench')
  assert.equal((await importWorld(readFileSync(saved.file, 'utf8'))).report.steps.length, paired.steps.length + 80)
  // A client may start the server in a folder it cannot write to.
  chmodSync(cwd, 0o555)
  const elsewhere = await tool('handover', heading).finally(() => chmodSync(cwd, 0o755))
  t.after(() => rmSync(elsewhere.file, { force: true }))
  assert.ok(!elsewhere.file.includes(basename(cwd)))
  assert.equal(readFileSync(elsewhere.file, 'utf8').length > 0, true)
})

test('handover removes a partial file before saving the complete copy elsewhere', async t => {
  const { Rehearsal } = await import('./rehearsal.ts')
  const { Session } = await import('@stuntnet/core')
  const copy = new Rehearsal()
  await copy.run({ kind: 'inspect', contract: xlm })
  const world = 'a'.repeat(31000)
  t.mock.method(Session.prototype, 'exportWorld', async () => world)
  const cwd = process.cwd()
  const dir = mkdtempSync(join(tmpdir(), 'stuntnet-test-'))
  t.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }) })
  process.chdir(dir)
  const handle = await open('probe', 'wx')
  await handle.close()
  t.mock.method(Object.getPrototypeOf(handle), 'writeFile', async function () {
    await this.write('partial')
    throw Error('Write interrupted')
  }, { times: 1 })
  const { file } = await copy.handover({ title: 'Test', finding: 'Test' })
  t.after(() => rmSync(file, { force: true }))
  assert.ok(isAbsolute(file))
  assert.equal(existsSync(basename(file)), false)
  assert.equal(readFileSync(file, 'utf8'), world)
})

test('a prior inspection cannot mix ledgers or turn a provider failure into a refusal', async t => {
  const { Rehearsal } = await import('./rehearsal.ts')
  const { Session } = await import('@stuntnet/core')
  const offline = globalThis.fetch
  let seq = 1, ledgers
  const call = Session.prototype.call
  t.mock.method(Session.prototype, 'call', async function (input) {
    const result = await call.call(this, input)
    ledgers = new Set(Object.values(result.readLedgers))
    return result
  })
  t.after(() => { globalThis.fetch = offline })
  globalThis.fetch = async (...args) => {
    const data = await (await offline(...args)).json()
    if (data.result.entries) data.result.latestLedger = seq
    return Response.json(data)
  }
  const [as, to] = catalog.accounts
  const copy = new Rehearsal()
  await copy.run({ kind: 'inspect', contract: xlm })
  seq++
  const transfer = { kind: 'call', contract: xlm, fn: 'transfer', as, args: [as, to, '10000000'] }
  const result = await copy.run(transfer)
  assert.equal(result.status, 'accepted')
  assert.deepEqual([...ledgers], [seq])
  globalThis.fetch = async () => new Response(null, { status: 400 })
  await assert.rejects(copy.run({ ...transfer, args: [as, catalog.contracts[0].address, '1'] }), { name: 'RpcUnavailable' })
})

test('cold balance requests fetch each token and balance together', async t => {
  const { Rehearsal } = await import('./rehearsal.ts')
  const offline = globalThis.fetch
  const requests = []
  t.after(() => { globalThis.fetch = offline })
  globalThis.fetch = async (url, init) => {
    const { method, params } = JSON.parse(init.body)
    requests.push(params.keys?.length ?? method)
    return offline(url, init)
  }
  const copy = new Rehearsal()
  for (const asset of [usdc, xlm]) {
    const result = await copy.run({ kind: 'balance', address: catalog.accounts[0], asset })
    assert.equal(result.status, 'accepted')
  }
  assert.deepEqual(requests.sort(), [2, 2, 4, 'getHealth', 'getNetwork'])
})

test('a changed account stays pinned while new keys arrive and the mixed run replays', async t => {
  const { Rehearsal } = await import('./rehearsal.ts')
  const { balanceKeys } = await import('../shared/hints.ts')
  const [as, to] = catalog.accounts
  const [key] = balanceKeys(xlm, as)
  const offline = globalThis.fetch
  let seq = 1, changed = false
  t.after(() => { globalThis.fetch = offline })
  globalThis.fetch = async (...args) => {
    const data = await (await offline(...args)).json()
    if (data.result.entries) {
      data.result.latestLedger = seq
      if (seq > 1) data.result.entries = data.result.entries.filter(row => {
        if (row.key === key) changed = true
        return row.key !== key
      })
    }
    return Response.json(data)
  }
  const copy = new Rehearsal()
  const balance = { kind: 'balance', address: as, asset: xlm }
  const before = await copy.run(balance)
  seq++
  const sale = await copy.run({ kind: 'call', contract: xlm, fn: 'transfer', as, args: [as, to, '10000000'] })
  assert.ok(changed)
  assert.equal(sale.status, 'accepted')
  assert.equal(sale.mixed, true)
  assert.deepEqual(sale.ledgers.sort(), [1, 2])
  await copy.run({ kind: 'undo' })
  assert.equal((await copy.run(balance)).value, before.value)
  const { link } = await copy.handover({ title: 'Mixed', finding: 'Two ledgers' })
  const { report } = await importWorld(new URL(link).hash.slice(3))
  assert.equal(report.sources[key], 1)
  assert.deepEqual((await replay(report)).filter(r => !r.same), [])
})
