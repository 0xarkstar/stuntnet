import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { xdr } from '@stellar/stellar-sdk'
import { usdc } from '../../core/known.ts'
import { holders } from '../../shared/common.ts'

// (func (export "echo") (param i64) (result i64) local.get 0)
// Reuse the environment version of the bundled add contract.
function echo(type) {
  const add = new WebAssembly.Module(readFileSync(new URL('../../core/test/add.wasm', import.meta.url)))
  const [env] = WebAssembly.Module.customSections(add, 'contractenvmetav0')
  const spec = xdr.ScSpecEntry.scSpecEntryFunctionV0(new xdr.ScSpecFunctionV0({
    name: 'echo', doc: '', outputs: [type],
    inputs: [new xdr.ScSpecFunctionInputV0({ name: 'value', type, doc: '' })]
  })).toXDR()
  const section = (name, data) => Buffer.concat([Buffer.from([0, 1 + name.length + data.length, name.length]), Buffer.from(name), data])
  return Buffer.concat([
    Buffer.from('0061736d0100000001060160017e017e03020100070801046563686f00000a0601040020000b', 'hex'),
    section('contractenvmetav0', Buffer.from(env)), section('contractspecv0', spec)
  ])
}

export async function workbench(t, url) {
  const { page } = t
  const field = selector => page.locator(selector)
  const text = selector => field(selector).innerText()
  const idle = () => field('[aria-disabled]').first().waitFor({ state: 'detached' })
  const run = async () => { await field('#run').click(); await idle() }
  const drop = async (name, buffer) => {
    await field('#file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer })
    await idle()
  }
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw Error('Denied') } } })
  })
  await page.goto(url + '#workbench')
  const failures = []
  function check(condition, message) { if (!condition) failures.push(message) }
  check(/own fresh copy.*scripts.*Stellar CLI/.test(await text('.connect p')), 'local server described as the browser copy')
  const type = xdr.ScSpecTypeDef
  for (const [kind, value, expected] of [[type.scSpecTypeI32(), '0', '0'], [type.scSpecTypeBool(), 'false', 'false'], [type.scSpecTypeSymbol(), '', '""']]) {
    await drop('echo.wasm', echo(kind))
    await field('#run').waitFor()
    if (value === '0') await field('#call-0').fill(value)
    await run()
    check(await text('.returned') === expected && !await field('.timeline .bad').count(), 'success for ' + expected)
    await field('#undostep').click()
    await idle()
    check((await text('.result')).includes('Undone: echo'), 'undo for ' + expected)
  }
  check(/signatures are not checked/i.test(await text('.call')), 'missing signature notice')
  const name = 'soroban_token_contract.wasm'
  await drop(name, echo(type.scSpecTypeSymbol()))
  const recipient = await field('.whole').getAttribute('title')
  await field('.other summary').click()
  await field('#address').fill(usdc)
  await field('#open').click()
  await field('#fn').selectOption('transfer')
  await field('.caller summary').click()
  await field('#call-1').fill(holders[1])
  await field('#caller').fill(holders[1])
  check(await field('#call-0').inputValue() === holders[1] && await text('#call-0-hint') === 'The caller', 'from did not follow Act as')
  await field('#caller').fill(holders[0])
  check(await field('#call-1').inputValue() === holders[1] && await text('#call-1-hint') !== 'The caller', 'typed recipient followed Act as')
  await field('#call-1').fill(recipient)
  await field('#call-2').fill('10000000')
  await run()
  check((await text('.returned')) === 'nothing' && !await field('.timeline li:last-child.bad').count(), 'void transfer failed')
  await field('.results th').filter({ hasText: name }).waitFor({ timeout: 3000 })
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'long balance name overflow')
  await field('#share').click()
  await idle()
  check(await field('.results input[readonly]').count() && !page.url().includes('#w='), 'manual link unavailable')
  const transfer = await field('.results input[readonly]').inputValue()
  const balances = () => field('.results tbody td b').allInnerTexts()
  const first = await balances()
  await run()
  await field('#caller').fill(holders[1])
  await field('#undostep').click()
  await idle()
  const restored = async () => {
    const labels = await field('.results tbody th').allTextContents()
    return labels.includes('Account GAFK…C3WQ USDC') && !labels.includes('Caller USDC')
  }
  check(await restored(), 'undo labelled the previous account as caller')
  await field('#caller').fill(holders[0])
  assert.equal(first.length, 2)
  assert.deepEqual(await balances(), first, 'undo lost the first transfer balances')
  await field('.source').filter({ hasText: 'Mainnet read at' }).waitFor()
  assert.equal(await field('.onmain').count(), 2, 'undo lost the mainnet comparison')
  const count = await field('.timeline li').count()
  await field('a[href="#comet"]').click()
  await page.goBack()
  await idle()
  check(await field('.timeline li').count() === count, 'navigation lost work')
  await drop('echo.wasm', echo(type.scSpecTypeSymbol()))
  await run()
  await field('#share').click()
  await idle()
  const link = await field('.results input[readonly]').inputValue()
  await page.goto(link)
  await field('.results .status').filter({ hasText: 'opened a shared copy' }).waitFor()
  check(await field('#fn').inputValue() === 'echo' && await text('.returned') === '""', 'empty result lost on share')
  await run()
  const beforeDamage = await field('.timeline li').count()
  for (const source of ['file', 'link']) {
    if (source === 'file') await drop('junk.stuntnet', Buffer.from('junk'))
    else {
      await page.evaluate(() => new Promise(resolve => {
        addEventListener('hashchange', () => resolve(), { once: true })
        location.hash = 'w=damaged'
      }))
      await idle()
    }
    check(/damaged/.test(await text('.results .status')), 'missing ' + source + ' error')
    await run()
    check((await text('.result .tag')).toLowerCase() === 'success', 'contract lost after bad ' + source)
  }
  await page.goBack()
  await page.waitForURL(link)
  await idle()
  check(await field('.timeline li').count() === beforeDamage + 2, 'Back after a damaged link lost calls')
  await t.check('workbench inputs')
  // Dispatch the navigation before the worker can answer the call.
  await page.evaluate(link => {
    document.querySelector('#run').click()
    history.pushState(null, '', link)
    dispatchEvent(new HashChangeEvent('hashchange'))
  }, transfer)
  await idle()
  check(await field('#fn').inputValue() === 'transfer', 'link ignored during call')
  await field('.caller summary').click()
  await field('#caller').fill(holders[1])
  await field('#fn').selectOption('balance')
  await field('#call-0').fill(recipient)
  await run()
  await field('#share').click()
  await idle()
  await page.goto(await field('.results input[readonly]').inputValue())
  await field('.results .status').filter({ hasText: 'opened a shared copy' }).waitFor()
  assert.equal(await field('#caller').inputValue(), holders[1])
  await field('#undostep').click()
  await idle()
  await field('#undostep').click()
  await idle()
  check((await balances()).includes('0.00'), 'shared transfer was not restored')
  check(await restored(), 'two undos in a shared copy labelled the previous account as caller')
  await page.goto(url + '#w=damaged')
  await page.reload()
  await field('#fresh').waitFor()
  const wasm = readFileSync(new URL('../../examples/floor_swap/floor_swap.wasm', import.meta.url))
  await page.evaluate(bytes => {
    new MutationObserver(() => {
      if (document.querySelector('h1')?.textContent === 'Reading your contract…') window.readingContract = true
    }).observe(document.querySelector('#app'), { childList: true })
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([new Uint8Array(bytes)], 'swap.wasm'))
    dispatchEvent(new DragEvent('drop', { dataTransfer }))
  }, [...wasm])
  await idle()
  check(await page.evaluate(() => window.readingContract), 'damaged link hid the file loading screen')
  check(await field('#setup-0').count(), 'damaged link hid the constructor')
  if (failures.length) assert.fail(failures.join(', '))
  await t.check('constructor after damaged link')
  await t.close()
}
