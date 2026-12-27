// Runs the page in a browser against saved mainnet state, then once live.
// --record saves the live state again. --testnet also deploys the sample there.
// CAPTURES=<folder> also writes screenshots.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isCode } from '../core/test/code.ts'
import { reader } from '../core/state.ts'
import { replayKeys } from './src/comet.ts'
import { replace, restore } from './test/recording.ts'
import { workbench } from './test/workbench.mjs'
import { chromium } from 'playwright'
import { preview } from 'vite'

const saved = new URL('./test/state.json.gz', import.meta.url)
const offline = process.argv.includes('--offline')
const record = process.argv.includes('--record')
const out = process.env.CAPTURES
const add = fileURLToPath(new URL('../core/test/add.wasm', import.meta.url))
const sizes = [[1440, 900], [1024, 768], [390, 844]]
const rpc = /mainnet\.sorobanrpc\.com|rpc\.lightsail\.network/
const tape = record || !existsSync(saved) ? { head: null, entries: {} } : JSON.parse(gunzipSync(readFileSync(saved)).toString())

// Comet's code is AGPL-3.0. It is never saved, only read from the network by hash.
const comet = /^AAAAB(4q8KJEwNcB0Ee1dE05r|9c1wzlfWVEBcs9c)/
const fetched = {}

const answer = route => answerAt(route, tape.head.sequence)
async function answerAt(route, latestLedger) {
  const request = route.request(), { id, method, params } = request.postDataJSON()
  const missing = (params.keys ?? []).filter(k => comet.test(k) && !fetched[k])
  if (!offline && missing.length) {
    // Pass a refused read back to the page so its reader tries the next provider.
    try {
      const result = await reader('mainnet', [request.url()])('getLedgerEntries', { keys: missing })
      for (const e of result.entries) fetched[e.key] = e
    } catch (error) {
      console.warn(step, 'Comet code read failed at', new URL(request.url()).host, error.message)
      return route.abort()
    }
  }
  const entries = (params.keys ?? []).map(k => tape.entries[k] ?? fetched[k]).filter(Boolean)
  const result = method === 'getLatestLedger' ? tape.head : { entries, latestLedger }
  return route.fulfill({ json: { jsonrpc: '2.0', id, result }, headers: { 'Access-Control-Allow-Origin': '*' } })
}
async function save(response) {
  if (!rpc.test(response.url()) || response.request().method() !== 'POST') return
  const { result } = await response.json()
  if (result?.headerXdr) {
    const { metadataXdr, ...head } = result
    tape.head = head
  }
  for (const e of result?.entries ?? []) {
    if (comet.test(e.key)) continue
    if (isCode(e.key)) e.xdr = replace(e.xdr, new Uint8Array())
    tape.entries[e.key] = e
  }
}

const server = await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
const url = `http://127.0.0.1:${server.httpServer.address().port}${server.config.base}`
const browser = await chromium.launch()

/** Text under AA contrast on its nearest painted background. Runs in the page. */
function contrast() {
  const parse = c => (c.match(/[\d.]+/g) ?? []).map(Number)
  const light = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
  const faint = []
  for (const e of document.querySelectorAll('#app *')) {
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) || !e.checkVisibility() || e.closest('[aria-hidden]')) continue
    let under = e
    while (under && parse(getComputedStyle(under).backgroundColor)[3] === 0) under = under.parentElement
    const style = getComputedStyle(e)
    const [a, b] = [light(parse(style.color)), light(parse(getComputedStyle(under ?? document.documentElement).backgroundColor))]
    const size = parseFloat(style.fontSize), large = size >= 24 || size >= 18.66 && style.fontWeight >= 700
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
    if (ratio < (large ? 3 : 4.5)) faint.push(`${e.textContent.trim().slice(0, 40)} ${ratio.toFixed(1)}`)
  }
  return faint
}

// RPC calls originate in the worker. Keep only the host and method, never payloads or share links.
const traces = new Map()
function trace(page) {
  const requests = new Map()
  traces.set(page, requests)
  page.once('close', () => traces.delete(page))
  page.on('request', r => {
    if (rpc.test(r.url()) && r.method() === 'POST') {
      requests.set(r, { host: new URL(r.url()).host, method: r.postDataJSON().method, start: Date.now(), status: 'pending' })
    }
  })
  page.on('response', r => {
    const entry = requests.get(r.request())
    if (entry) entry.status = r.status()
  })
  function finish(r) {
    const entry = requests.get(r)
    if (!entry) return
    entry.end = Date.now()
    if (r.failure() && entry.status === 'pending') entry.status = r.failure().errorText
  }
  page.on('requestfinished', finish)
  page.on('requestfailed', finish)
}

function reads(page, live, name, start, limit) {
  const count = traces.get(page).size
  console.log(live ? 'live' : 'saved', name, count, 'POSTs in', Date.now() - start, 'ms')
  // Live requests include extra attempts on slow or busy providers.
  if (!live && count > limit) throw Error(name + ' exceeded ' + limit + ' POSTs')
}

async function open([width, height], live) {
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true })
  const page = await context.newPage()
  trace(page)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => m.type() === 'error' && errors.push(m.text()))
  // Layout shift is measured from the first paint on, except after a click or key.
  await page.addInitScript(() => {
    globalThis.shift = 0
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) globalThis.shift += e.value
    }).observe({ type: 'layout-shift', buffered: true })
  })
  const responses = []
  if (!live) await context.route(rpc, answer)
  else if (record) context.on('response', r => responses.push(save(r)))
  return {
    page,
    async shot(name, fullPage = false) {
      if (live && out) await page.screenshot({ path: join(out, `${name}-${width}x${height}.png`), fullPage })
    },
    async check(name) {
      const wide = await page.evaluate(() => {
        const text = [...document.querySelectorAll('h1, h2, .big, .price, .figures strong, .go, td, #fn')].map(e => {
          const range = document.createRange()
          range.selectNodeContents(e)
          return range.getBoundingClientRect().right
        })
        return Math.max(document.documentElement.scrollWidth, ...text) - innerWidth
      })
      if (wide > 0) throw Error(`${name} at ${width} is ${wide}px too wide`)
      if (errors.length) throw Error(`${name} at ${width}: ${errors.join('; ')}`)
      const faint = await page.evaluate(contrast)
      if (faint.length) throw Error(`${name} at ${width} has faint text: ${faint.join('; ')}`)
    },
    async steady(name) {
      const shift = await page.evaluate(() => globalThis.shift)
      if (shift > 0.02) throw Error(`${name} at ${width} moved by ${shift.toFixed(3)} without a click`)
    },
    async close() { await Promise.all(responses); await context.close() }
  }
}

async function whale(size, live) {
  const t = await open(size, live)
  const { page } = t
  const text = async s => (await page.locator(s).innerText()).replace(/\s+/g, ' ').trim()
  await page.goto(url)
  await page.locator('.strip-price b').waitFor({ timeout: 60000 })
  await page.evaluate(() => document.fonts.ready)
  await t.check('start')
  await t.steady('start')
  await t.shot('start')
  const proof = await page.locator('.proof a').getAttribute('href')
  if (!proof.endsWith('/blob/main/docs/accuracy.md')) throw Error('50 of 50 links to ' + proof)
  // Keyboard only: the button is focused, pressed, and focus follows the screen.
  await page.locator('#whale').press('Enter')
  await page.locator('#sell').waitFor()
  const held = await text('.big')
  await t.check('whale')
  await t.shot('whale')
  await page.locator('#sell').press('Enter')
  await page.locator('.real [role=status]', { hasText: 'Checked again' }).waitFor({ timeout: 60000 })
  const [real, copy] = [await text('.real .price'), await text('.copy .price')]
  if (!(parseFloat(copy) < parseFloat(real) / 1000)) throw Error(`No crash: ${copy} beside ${real}`)
  await page.waitForTimeout(1300)
  await t.check('sold')
  await t.shot('sold')
  console.log(live ? 'live' : 'saved', size[0], '|', await text('h1'), '|', real, '|', copy, '|', await text('.real .fine'))
  await page.locator('#undo').click()
  await page.locator('h1', { hasText: 'Undone' }).waitFor()
  if (await text('.big') !== held) throw Error('Undo did not restore the balance')
  await t.check('undone')
  await t.shot('undone')
  await t.close()
}
async function incident(size, live) {
  const t = await open(size, live)
  const { page } = t
  const text = async s => (await page.locator(s).innerText()).replace(/\s+/g, ' ').trim()
  const start = Date.now()
  // One click from the start screen to the result.
  await page.goto(url)
  await page.getByRole('link', { name: 'Make the same swap' }).press('Enter')
  await page.locator('.network').waitFor()
  await t.check('comet loading')
  await t.shot('comet-loading')
  const waiting = await page.locator('.meter').boundingBox()
  await page.locator('#fixed, #retry, #same:not([aria-disabled])').waitFor({ timeout: 16000 })
  if (!await page.locator('#fixed').isVisible()) throw Error('The first swap failed')
  reads(page, live, 'August replay', start, 12)
  const broken = [await text('#records'), await text('#held')]
  const [records, held] = broken.map(s => Number(s.replace(/\D/g, '')))
  if (held - records !== 101000) throw Error('Unexpected gap: ' + broken)
  if (!(await text('.scope')).includes('717,518')) throw Error('The gap is not set apart from the loss')
  const colour = s => page.locator(s).evaluate(e => getComputedStyle(e).color)
  if (await colour('#records') !== 'rgb(144, 32, 16)' || await colour('#held') !== 'rgb(21, 21, 18)') throw Error('Red is on the wrong number')
  const arrived = await page.locator('.meter').boundingBox()
  if (Math.abs(arrived.y - waiting.y) > 1 || Math.abs(arrived.height - waiting.height) > 1) {
    throw Error(`The pool panel moved at ${size[0]}: ${JSON.stringify([waiting, arrived])}`)
  }
  await page.locator('.strip .fine', { hasText: 'Read at ledger' }).waitFor({ timeout: 60000 })
  await page.waitForTimeout(1300)
  await t.check('comet broken')
  await t.shot('comet-broken')
  await page.locator('#fixed').press('Enter')
  await page.locator('h1', { hasText: 'The fix refused it' }).waitFor({ timeout: 16000 })
  if (!(await text('.lead')).includes('ErrSameToken')) throw Error('Not refused by name: ' + await text('.lead'))
  if (await text('#records') !== await text('#held')) throw Error('The fixed pool lost count')
  await t.check('comet fixed')
  await t.shot('comet-fixed')
  const refused = await text('.lead b')
  await page.locator('#again').press('Enter')
  await page.locator('#same').waitFor()
  if (await text('#records') !== '778,230' || await text('#gap') !== '0') throw Error('Undo did not restore the pool')
  await t.check('comet')
  await t.shot('comet')
  // The header link must renew the original pool reading even with a staged copy.
  if (!live) {
    await page.locator('.mark').click()
    await page.locator('.hero').waitFor()
    const next = tape.head.sequence + 100
    await page.context().route(rpc, route => answerAt(route, next))
    await page.locator('nav a[href="#comet"]').click()
    await page.locator('.strip .fine', { hasText: next.toLocaleString('en-US') }).waitFor({ timeout: 5000 })
  }
  await page.locator('#same').press('Enter')
  await page.locator('#fixed').waitFor()
  if (await text('#records') !== broken[0]) throw Error('The second swap differs')
  console.log(live ? 'live' : 'saved', size[0], '| Comet:', broken.join(' in the records, really '), '| fixed:', refused)
  await t.close()
}
async function bench(size, live) {
  const t = await open(size, live)
  const { page } = t
  const idle = () => page.locator('[aria-disabled]').first().waitFor({ state: 'detached', timeout: 60000 })
  const text = async s => (await page.locator(s).innerText()).replace(/\s+/g, ' ').trim()
  const run = async () => {
    await page.locator('#run').press('Enter')
    await page.locator('.result .tag', { hasText: /Success|Refused/ }).waitFor({ timeout: 60000 })
    await idle()
  }
  const choose = (p, name) => p.locator('#fn').selectOption(name)
  const read = () => page.locator('.source', { hasText: 'Mainnet read at' }).waitFor({ timeout: 60000 })
  const usdc = () => page.locator('.results tr:has-text("Caller USDC") td').allInnerTexts()
  const start = Date.now()
  await page.goto(url)
  await page.locator('nav a[href="#workbench"]').click()
  await page.evaluate(() => document.fonts.ready)
  await t.check('home')
  await t.shot('workbench-start')

  await page.locator('#sample').press('Enter')
  await page.locator('#run').waitFor({ timeout: 60000 })
  reads(page, live, 'first sample', start, 16)
  await read()
  reads(page, live, 'sample with comparison', start, 16)
  await t.check('ready')
  await t.shot('workbench-ready')
  if (await page.locator('#sell').inputValue() !== '5,000') throw Error('The sample does not start with 5,000 USDC')
  // The contract's own error, by its own name.
  await run()
  if (!(await text('.result')).includes('BelowFloor, error 1')) throw Error('No named error: ' + await text('.result'))
  await read()
  await t.check('error')
  await t.shot('workbench-error')
  if (!(await text('#run')).includes('Retry with 100 USDC')) throw Error('No retry: ' + await text('#run'))
  if (!(await text('#raw')).includes('1,000,000,000')) throw Error('Raw amount: ' + await text('#raw'))
  const panel = await page.locator('.results table').boundingBox()
  // What the visitor opened survives the repaint when mainnet's values arrive.
  await page.locator('.caller summary').click()
  await run()
  await read()
  if (!await page.evaluate(() => document.querySelector('.caller').open)) throw Error('The caller folded away by itself')
  await page.locator('.caller summary').click()
  const settled = await page.locator('.results table').boundingBox()
  if (Math.abs(settled.y - panel.y) > 40) throw Error('The balances jumped')
  const sold = await text('.timeline li:nth-child(3)')
  if (!/Paid 100.00 USDC, got [\d.]+ XLM/.test(sold)) throw Error('Unexpected sale: ' + sold)
  if (!/^[\d.]+ XLM received$/.test(await text('.returned'))) throw Error('Unexpected headline: ' + await text('.returned'))
  const [mine, real] = await usdc(), [before, after] = mine.replace('was', '').trim().split(/\s+/)
  if (!after || before === after) throw Error('The sale changed nothing: ' + mine)
  if (!live && real !== before) throw Error(`Mainnet moved: ${before} is now ${real}`)
  await t.check('workbench')
  await t.shot('workbench')
  await t.shot('workbench-full', true)
  console.log(live ? 'live' : 'saved', size[0], '|', sold, '|', await text('.returned'), '|', await text('.source'))

  await page.locator('#share').click()
  await page.locator('.results > .status', { hasText: /link/ }).waitFor()
  await idle()
  const link = await page.locator('.results input[readonly]').inputValue()
  if (!link.includes('#w=')) throw Error('No link: ' + await text('.results > .status'))
  const other = await open(size, live)
  await other.page.goto(link)
  await other.page.locator('.timeline li').nth(1).waitFor({ timeout: 60000 })
  if (new URL(link).pathname !== '/stuntnet/') throw Error('Share lost the Pages path')
  await other.page.reload()
  await other.page.locator('.timeline li').nth(1).waitFor({ timeout: 60000 })
  const seen = await other.page.locator('.timeline li b').allInnerTexts()
  if (seen.length !== 2 || seen[1] !== 'swap_with_floor') throw Error('Shared history: ' + seen)
  if (await other.page.locator('.returned').innerText() !== await text('.returned')) throw Error('Missing shared result')
  if (!(await other.page.locator('.timeline').innerText()).includes('Paid 100.00 USDC')) throw Error('Missing shared payment')
  const shared = await other.page.locator('.results tr:has-text("Caller USDC") td').first().innerText()
  if (shared !== mine) throw Error('Shared balance differs: ' + shared)
  await other.check('reopened sale')
  await choose(other.page, 'quote')
  await other.page.locator('#call-0').fill('1000000000')
  await other.page.locator('#run').click()
  await other.page.locator('.result small', { hasText: 'at 7 decimals' }).waitFor()
  const theirs = await other.page.locator('.returned').innerText()
  await other.check('shared')
  await other.shot('shared', true)
  await other.close()
  await choose(page, 'quote')
  await run()
  if (!/^[\d.]+ XLM per USDC$/.test(await text('.returned'))) throw Error('Quote reads ' + await text('.returned'))
  if (await text('.raw') !== 'Raw result ' + theirs) throw Error('The shared copy answers differently')
  // The testnet form opens below with translated values. Nothing is signed until Deploy.
  await page.locator('#testnet').press('Enter')
  await page.locator('#publish').waitFor({ timeout: 60000 })
  await idle()
  // Ask the document, not a located element: a repaint may replace the element in between.
  if (!await page.evaluate(() => document.activeElement.matches('.testnet h2'))) throw Error('Focus did not follow to testnet')
  await t.check('testnet form')
  await t.shot('testnet-form')
  console.log(live ? 'live' : 'saved', size[0], '| link of', link.length, 'characters answers the same')

  await page.locator('#undostep').click()
  await page.locator('.result', { hasText: 'Undone: Price for 100 USDC' }).waitFor()
  await idle()
  await page.locator('#undostep').click()
  await page.locator('.result', { hasText: 'Undone: Sell 100 USDC' }).waitFor()
  await idle()
  if ((await usdc())[0].trim() !== before) throw Error('Undo left ' + (await usdc())[0])
  await t.check('undone sale')
  await page.locator('#reset').click()
  await page.locator('h1', { hasText: 'Drop your contract' }).waitFor()
  await t.check('reset')

  // A contract that is already on mainnet, and an address that is not one.
  await page.locator('#address').fill('CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH')
  await page.locator('#address').press('Enter')
  await page.locator('h1', { hasText: 'Soroswap Router' }).waitFor({ timeout: 60000 })
  await t.check('router')
  await t.shot('router')
  // An empty value is explained on its field, not blamed on the network.
  await choose(page, 'router_get_amounts_out')
  await page.locator('#run').press('Enter')
  await page.locator('[aria-invalid]').waitFor()
  await idle()
  if (!(await text('.field small.bad')).includes('is empty')) throw Error('No message on the empty field')
  if (!await page.evaluate(() => document.activeElement.matches('[aria-invalid]'))) throw Error('Focus is not on the empty field')
  // A contract that is a token says what its amounts mean.
  await page.locator('.other summary').click()
  await page.locator('#address').fill('CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75')
  await page.locator('#address').press('Enter')
  await page.locator('h1', { hasText: /^USDC$/ }).waitFor({ timeout: 60000 })
  await choose(page, 'balance')
  await run()
  if (!/^[\d,]+\.\d\d USDC$/.test(await text('.returned'))) throw Error('Token balance reads ' + await text('.returned'))
  // Any caller: the page takes an address nobody has a key for.
  await page.locator('.caller summary').click()
  await page.locator('#caller').fill('GBYEQK4GKIQ6PW7YGM6SNN5SGKNJ2ZPOIOJ3RXAHHKHQAHV4I66TXO6S')
  if (await text('#who') !== 'GBYE…TXO6S'.replace('TXO6S', 'XO6S')) throw Error('Caller reads ' + await text('#who'))
  await page.locator('.other summary').click()
  await page.locator('#file').setInputFiles(add)
  await page.locator('h1', { hasText: 'add.wasm' }).waitFor()
  await page.locator('#call-0').fill('2')
  await page.locator('#call-1').fill('3')
  await run()
  if (await text('.returned') !== '5') throw Error('2 + 3 is ' + await text('.returned'))
  await t.check('dropped')

  // Too large for a link: 40 KB of noise in a custom section. It becomes a file.
  const noise = Buffer.concat([Buffer.from([1, 120]), randomBytes(40000)])
  const size7 = n => n < 128 ? [n] : [n & 127 | 128, ...size7(n >> 7)]
  const buffer = Buffer.concat([readFileSync(add), Buffer.from([0, ...size7(noise.length)]), noise])
  await page.locator('.other summary').click()
  await page.locator('#file').setInputFiles({ name: 'large.wasm', mimeType: 'application/wasm', buffer })
  await page.locator('h1', { hasText: 'large.wasm' }).waitFor()
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#share').click()])
  await page.goto(url)
  await page.goto(url + '#workbench')
  await page.reload()
  await page.locator('#file').setInputFiles({
    name: download.suggestedFilename(), mimeType: 'text/plain', buffer: readFileSync(await download.path())
  })
  await page.locator('.timeline li').nth(2).waitFor()
  await t.check('opened file')

  // A link that cannot be opened says so and offers a fresh copy.
  const damaged = await open(size, live)
  await damaged.page.goto(url + '#w=damaged')
  await damaged.page.locator('h1', { hasText: 'did not open' }).waitFor({ timeout: 60000 })
  await damaged.check('damaged link')
  await damaged.shot('shared-damaged')
  await damaged.page.locator('#fresh').press('Enter')
  await damaged.page.locator('h1', { hasText: 'Drop your contract' }).waitFor()
  await damaged.close()
  await t.close()
}
async function testnet() {
  const t = await open(sizes[0], true)
  const { page } = t
  await page.goto(url + '#workbench')
  await page.locator('#sample').click()
  await page.locator('#testnet').click({ timeout: 60000 })
  await page.locator('#publish').waitFor({ timeout: 60000 })
  await t.check('testnet form')
  await page.locator('#publish').click()
  await page.locator('.receipt, .testnet [role=alert]').first().waitFor({ timeout: 180000 })
  console.log('testnet |', (await page.locator('.testnet').innerText()).replace(/\s+/g, ' '))
  for (const a of await page.locator('.testnet a').all()) console.log('testnet |', await a.getAttribute('href'))
  if (!await page.locator('.receipt').count()) throw Error('Nothing was deployed')
  await t.check('testnet')
  await t.shot('testnet', true)
  await page.setViewportSize({ width: 390, height: 844 })
  await t.check('testnet at 390')
  if (out) await page.locator('.testnet').screenshot({ path: join(out, 'testnet-390x844.png') })
  await t.close()
}
async function slowSample() {
  const t = await open(sizes[0], false)
  const { page } = t
  const slow = async route => {
    await new Promise(resolve => setTimeout(resolve, 5400))
    await answer(route)
  }
  await page.context().route(rpc, slow)
  await page.goto(url + '#workbench')
  const start = Date.now()
  await page.locator('#sample').click()
  await page.locator('#run, .home .status.bad').waitFor({ timeout: 15500 })
  console.log('slow sample in', Date.now() - start, 'ms')
  if (!await page.locator('#run').isVisible()) {
    const message = await page.locator('.home .status.bad').innerText()
    if (message !== 'The public Stellar server did not answer. Try again.') throw Error(message)
    await page.context().unroute(rpc, slow)
    await page.locator('#sample').click()
    await page.locator('#run').waitFor({ timeout: 5000 })
  }
  await t.close()
}

async function limited(size) {
  const t = await open(size, false)
  const { page } = t
  const busy = r => r.fulfill({ status: 429, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' })
  await page.context().unroute(rpc)
  await page.context().route(rpc, busy)
  await page.goto(url)
  await page.locator('.strip', { hasText: 'limiting requests' }).waitFor()
  await page.locator('#whale').click()
  await page.locator('.choices .status', { hasText: 'limiting requests' }).waitFor()
  await page.getByRole('link', { name: 'Make the same swap' }).click()
  await page.locator('h1', { hasText: 'Couldn’t read the pool' }).waitFor()
  if (!(await page.locator('.lead').innerText()).includes('limiting requests')) throw Error('No reason for the failed read')
  if (out) await page.screenshot({ path: join(out, `comet-error-${size[0]}x${size[1]}.png`) })
  await page.context().unroute(rpc)
  // Fail after the initial reading. A manual retry must start with fresh values.
  const retry = page.getByRole('button', { name: 'Read it again' })
  await page.context().route(rpc, r => r.request().postDataJSON().params.keys?.length === 1 ? busy(r) : answer(r))
  await retry.click()
  await page.locator('h1', { hasText: 'Couldn’t read the pool' }).waitFor()
  await page.context().unroute(rpc)
  await page.context().route(rpc, answer)
  const before = traces.get(page).size
  await retry.click()
  await page.locator('#same').waitFor()
  const retried = [...traces.get(page).keys()].slice(before)
  if (!retried.some(r => r.postDataJSON().params.keys?.includes(replayKeys[0]))) throw Error('Retry reused the pool reading')

  // Both swaps work after setup even when the fresh mainnet reading fails.
  await page.context().unroute(rpc)
  await page.context().route(rpc, busy)
  await page.locator('#same').click()
  await page.locator('#fixed').click({ timeout: 16000 })
  await page.locator('.lead', { hasText: 'ErrSameToken' }).waitFor({ timeout: 16000 })
  await page.locator('#again').click()
  await page.locator('#same').waitFor()

  // A reading that cannot be renewed stays, and is called saved.
  await page.locator('#same').click()
  await page.locator('.strip', { hasText: 'Saved reading' }).waitFor()
  await page.context().unroute(rpc)
  await page.context().route(rpc, answer)
  await page.locator('.mark').click()
  await page.locator('.strip-price b').waitFor()
  await page.locator('#whale').click()
  await page.locator('#sell').waitFor()
  await t.close()
  console.log('rate limit, retry and saved reading at', size[0])
}

let step = `saved workbench inputs ${sizes[2][0]}`
async function flows(size, live) {
  const checks = [whale, bench, incident]
  const run = async check => {
    try {
      await check(size, live)
    } catch (error) {
      step = `${live ? 'live' : 'saved'} ${check.name} ${size[0]}`
      throw error
    }
  }
  // Keep the workbench's live comparisons out of the other two pages' opening burst.
  if (record) {
    for (const check of checks) await run(check)
  } else if (live) {
    await Promise.all([run(whale), run(incident)])
    await run(bench)
  } else await Promise.all(checks.map(run))
}

async function render() {
  if (record) {
    await flows(sizes[0], true)
    step = 'save recording'
    writeFileSync(saved, gzipSync(JSON.stringify(tape)))
  }
  step = 'restore recording'
  await restore(tape.entries)
  // Finish any live code download before counting the saved page's requests.
  const keys = replayKeys.filter(k => comet.test(k) && !fetched[k])
  if (keys.length) {
    const result = await reader('mainnet')('getLedgerEntries', { keys })
    for (const e of result.entries) fetched[e.key] = e
  }
  for (const size of sizes) await flows(size, false)
  if (!record) {
    step = 'slow sample and retry'
    await slowSample()
    for (const size of sizes) await flows(size, true)
    for (const size of sizes) {
      step = `rate limit ${size[0]}`
      await limited(size)
    }
  }
  if (process.argv.includes('--testnet')) {
    step = 'testnet'
    await testnet()
  }
}

try {
  if (!record) await workbench(await open(sizes[2], false), url)
  if (!offline) await render()
} catch (error) {
  console.error('Failed:', step)
  const now = Date.now()
  for (const [page, requests] of traces) {
    console.error('Page:', await page.evaluate(() => document.body.innerText).catch(e => e.message))
    for (const { host, method, start, end, status } of requests.values()) {
      console.error(host, method, status, (end ?? now) - start + 'ms')
    }
  }
  throw error
} finally {
  await browser.close()
  await server.close()
}
