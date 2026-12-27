import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Session, catalog } from '@stuntnet/core'
import { deployment, runTrial } from '../../core/report.ts'

const sample = readFileSync(new URL('../src/saved.stuntnet', import.meta.url), 'utf8')
const decode = encoded => JSON.parse(gunzipSync(Buffer.from(encoded, 'base64url')))
const saved = decode(sample)
const pkg = 'https://0xarkstar.github.io/stuntnet/mcp.tgz'
const commands = {
  'Claude Code': 'claude mcp add --transport stdio stuntnet -- npx -y ' + pkg,
  Codex: 'codex mcp add stuntnet -- npx -y ' + pkg,
  Cursor: JSON.stringify({ mcpServers: { stuntnet: { command: 'npx', args: ['-y', pkg] } } })
}

export async function agent(t, url, checkReads) {
  const { page } = t
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const engine = page.waitForResponse(/stuntnet-.*\.wasm$/)
  await page.goto(url)
  await page.locator('.agent-start').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await t.check('start')
  await t.steady('start')
  await t.shot('start', true)
  for (const [name, command] of Object.entries(commands)) {
    await page.getByRole('button', { name, exact: true }).click()
    assert.equal(await page.locator('#command').innerText(), command)
    await page.locator('#copy').click()
    await page.locator('#copy', { hasText: 'Copied' }).waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), command)
    await t.check(name)
  }

  const n = saved.report.steps.length
  assert.match(await page.locator('.ticket').innerText(), new RegExp(n + ' steps'))
  await page.getByRole('link', { name: 'See what an agent found' }).press('Enter')
  await page.locator('#status', { hasText: 'Not run' }).waitFor()
  assert.equal(await page.locator('.comparison', { hasText: 'Same' }).count(), 0)
  assert.ok((await page.locator('.agent-report').innerText()).includes(saved.report.title))
  await t.check('report')
  await t.shot('report', true)
  // Short replays can finish between two Playwright polls.
  await page.evaluate(() => {
    globalThis.sawStep = false
    const watch = new MutationObserver(() => {
      if (document.querySelector('.track .match + .current')) {
        globalThis.sawStep = true
        watch.disconnect()
      }
    })
    watch.observe(document.querySelector('.agent-report'), { attributes: true, childList: true, subtree: true })
  })
  await (await engine).finished()
  await page.context().setOffline(true)
  await page.locator('#replay').press('Enter')
  await page.locator('#status', { hasText: 'All ' + n + ' match' }).waitFor()
  assert.ok(await page.evaluate(() => globalThis.sawStep), 'No replay progress')
  assert.ok(await page.locator('.comparison', { hasText: 'Same' }).count())
  assert.equal(await page.locator('.pair .comparison', { hasText: 'Same' }).count(), 6)
  for (const pair of await page.locator('.pair').all()) {
    const [left, right] = await pair.locator('li').evaluateAll(items => items.map(item => item.getBoundingClientRect()))
    if (page.viewportSize().width === 390) assert.equal(left.bottom, right.top)
    else assert.equal(left.right, right.left)
  }
  await t.check('replay')
  await t.shot('report-same', true)
  await page.locator('#all > summary', { hasText: 'All ' + n + ' steps' }).click()
  assert.equal(await page.locator('#all .raw-step .comparison', { hasText: 'Same' }).count(), n)
  await t.check('expanded report')
  checkReads()
  await page.context().setOffline(false)

  const deploy = page.viewportSize().width === 390
  let sent = false
  await page.context().route(/testnet\.stellar\.org|friendbot/, route => { sent = true; return route.abort() })
  await page.locator(deploy ? '#deploy-version' : '#continue').click()
  await page.locator(deploy ? '#publish' : '#run').waitFor()
  const last = saved.actions.findLast(a => a.item.kind === 'deploy')
  assert.equal(await page.locator('.timeline .whole').getAttribute('title'), last.item.contract)
  assert.equal(await page.locator('.timeline li').count(), saved.actions.length)
  assert.equal(sent, false, 'The testnet form made a request before confirmation')
  await t.check('continued copy')
  await t.close()
}

// Use a short, independent copy to check the saved outcome against a real return value.
async function example() {
  const initial = { ...saved.initial, budget: undefined }
  const session = new Session('mainnet', initial, async keys => ({
    seq: initial.seq, base: Object.fromEntries(keys.map(k => [k, null]))
  }))
  const [as] = catalog.accounts
  const input = deployment(readFileSync(new URL('../../core/test/add.wasm', import.meta.url)), as, [])
  const { outcome } = await runTrial(session, input)
  const call = { kind: 'call', as, contract: outcome.value, fn: 'add', args: [20, 22] }
  const steps = [{ input, outcome, label: '<em>test</em>' },
    { input: call, outcome: (await runTrial(session, call)).outcome, reason: '<em>reason</em>' }]
  return decode(await session.exportWorld({ title: 'Addition', finding: '<em>finding</em>', untested: '<em>gap</em>', steps }))
}

export async function sharedReport(t, url, rpc) {
  const { page } = t
  const copy = await example()
  const encode = () => gzipSync(JSON.stringify(copy)).toString('base64url')
  // Public settings are missing until the provider recovers. The report must still open.
  copy.initial.budget = true
  const busy = r => r.fulfill({ status: 429, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' })
  await page.context().route(rpc, busy)
  await page.goto(url + '#w=' + encode())
  await page.locator('#replay').click()
  await page.locator('#status', { hasText: 'Server unreachable' }).waitFor()
  const report = page.locator('.agent-report')
  assert.ok((await report.innerText()).includes('<em>finding</em>'))
  assert.equal(await report.locator('em', { hasText: /test|reason|finding|gap/ }).count(), 0)
  assert.equal(await report.getByText('Expected', { exact: true }).count(), 0)
  await page.context().unroute(rpc, busy)
  await page.locator('#replay').click()
  await page.locator('#status', { hasText: 'All 2 match' }).waitFor()

  copy.report.steps[1].outcome.value = 41
  await page.goto(url + '#workbench')
  await page.locator('#file').setInputFiles({ name: 'changed.stuntnet', mimeType: 'text/plain', buffer: Buffer.from(encode()) })
  await page.locator('#replay').click()
  await page.locator('#status', { hasText: '1 result changed' }).waitFor()
  const diff = await page.locator('.comparison', { hasText: 'Different' }).first().innerText()
  assert.ok(diff.includes('41') && diff.includes('42'), diff)
  await t.check('different result')
  await page.locator('#details button').click()
  assert.match(await page.locator('#all .actual').innerText(), /Different value/)
  await page.locator('#replay').click()
  await page.locator('#status', { hasText: '1 result changed' }).waitFor()
  assert.equal(await page.locator('#all .actual').count(), 1)

  copy.report.finding = 'Paid 1.25 XLM. The retry failed. ' + 'More details. '.repeat(30)
  copy.report.steps[1].outcome.value = 42
  copy.report.steps[1].expect = 'accepted'
  copy.report.steps[1].reason = 'x'.repeat(500)
  copy.report.steps.push(...Array(18).fill(copy.report.steps[1]))
  await page.goto(url + '#w=' + encode())
  await page.locator('#replay').click()
  await page.locator('#status', { hasText: 'All 20 match' }).waitFor()
  assert.equal(await report.getByText('Expected', { exact: true }).count(), 19)
  assert.equal(await report.locator('.pair').count(), 0)
  assert.equal(await report.locator('li[id^="trial-"]:visible').count(), 20)
  assert.equal(await report.locator('h1.compact').count(), 1)
  assert.ok(!(await report.innerText()).includes('More details.'))
  assert.ok((await report.innerText()).includes('Paid 1.25 XLM. The retry failed.'))
  await report.getByText('Read all of it').click()
  assert.ok((await report.innerText()).includes('More details.'))
  await t.check('long clean report')

  // Dropping a report also works when the workbench URL holds an earlier copy.
  delete copy.report
  await page.goto(url + '#w=' + encode())
  await page.locator('#run').waitFor()
  await page.locator('#file').setInputFiles({ name: 'saved.stuntnet', mimeType: 'text/plain', buffer: Buffer.from(sample) })
  await page.locator('#replay').waitFor({ timeout: 5000 })
  await t.close()
}
