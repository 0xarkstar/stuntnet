import './workbench.css'
import { known } from '../../core/known.ts'
import { arrow, network } from './art.ts'
import type { Fn, Loaded, Outcome, Row, Step, Token } from '../../shared/bench.ts'
import { run } from './client.ts'
import { amount, clock, escapeHtml as esc, ledger, short, trouble } from '../../shared/format.ts'
import type { Field } from '../../shared/spec.ts'
import type { Published } from './testnet.ts'
import type { Preview } from './report.ts'
import { holders, longest, unreachable } from '../../shared/common.ts'

const hundred = '1000000000'
const large = '5,000'

interface Entry extends Step { bad?: boolean }
// A null address follows Act as until the user edits it.
type Inputs = (string | null)[]
interface Pending { name: string, wasm: Uint8Array, fields: Field[], typed: Inputs }
interface Testnet {
  wasm?: Uint8Array, fields: Field[], values: string[], changed: boolean[], account: string
  steps: string[], done?: Published, error: string
}
const state = {
  info: undefined as { ledger: number, time: number } | undefined,
  loaded: undefined as Loaded | undefined,
  sample: '', pool: '', shared: false,
  /** The sample's amount as people write it. The contract gets the whole number. */
  sell: '5,000', undone: '',
  pending: undefined as Pending | undefined,
  /** Constructor values by contract, offered again for testnet. */
  built: {} as Record<string, string[]>,
  fn: '', typed: {} as Record<string, Inputs>, caller: holders[0], address: '',
  steps: [] as Entry[],
  outcome: undefined as Outcome | undefined,
  rows: [] as Row[],
  /** Mainnet's balances by asset and address, as last read. */
  mainnet: undefined as { values: Record<string, string>, ledger: number, lastLedger: number, at: number } | undefined,
  reading: '' as '' | 'now' | 'failed',
  testnet: undefined as Testnet | undefined,
  /** The id of a required field that was left empty. */
  missing: '',
  /** Why a shared copy did not open. */
  broken: '',
  busy: '', error: '', note: '', link: ''
}
let paint = (_moved?: boolean) => {}
let refreshPrice = () => {}
let displayReport: (preview: Preview, encoded: string) => void
/** The function of our own sample that gets a sentence in place of fields. */
const sentence = () => state.loaded?.address === state.sample && /^(swap_with_floor|quote)$/.test(state.fn) ? state.fn : ''
const cell = (r: Row) => r.asset + r.address
function stroops(text: string) {
  const [, whole, part = ''] = text.trim().match(/^(\d[\d,]*)(?:\.(\d{0,7}))?$/) ?? []
  return whole ? BigInt(whole.replaceAll(',', '') + part.padEnd(7, '0')) : 0n
}

const names = new Map<string, string>(known.map(k => [k.address, k.name]))

function hint(f: Field, value: string, token?: Token) {
  if (f.kind === 'address') return names.get(value) ?? f.help
  const digits = value.replace(/[,_\s]/g, '')
  if (/128/.test(f.type) && /^\d{4,}$/.test(digits)) {
    const places = token && /amount|^value$/.test(f.name) ? token.decimals : 7
    const text = digits.padStart(places + 1, '0')
    return `${text.slice(0, -places).replace(/\B(?=(\d{3})+$)/g, ',')}.${text.slice(-places).replace(/(?<=..)0+$/, '')} ${places === token?.decimals && /amount|^value$/.test(f.name) ? token.symbol : 'at 7 decimals'}`
  }
  return f.help || (f.kind === 'json' ? 'JSON. Write large numbers in quotes' : f.kind === 'hex' ? 'Hexadecimal' : '')
}
/** Stop before the call when a value the contract needs is empty. */
function need(group: string, fields: Field[], typed: string[]) {
  const i = fields.findIndex((f, i) => !f.optional && f.kind !== 'text' && !typed[i]?.trim())
  state.missing = i < 0 ? '' : `${group}-${i}`
  return !!state.missing
}
const resolveInputs = (typed: Inputs) => typed.map(value => value ?? state.caller)
function input(f: Field, i: number, typed: string | null, group: string, note = '') {
  const value = typed ?? state.caller
  if (typed === null) note = 'The caller'
  const empty = state.missing === `${group}-${i}`
  const attrs = `id="${group}-${i}" data-group="${group}" data-i="${i}" ${typed === null ? 'data-caller' : ''} autocomplete="off" spellcheck="false" aria-describedby="${group}-${i}-hint" ${empty ? 'aria-invalid="true"' : ''}`
  const control = f.kind === 'bool'
    ? `<select ${attrs}>${['false', 'true'].map(v => `<option ${v === value ? 'selected' : ''}>${v}</option>`).join('')}</select>`
    : f.kind === 'json' ? `<textarea rows="2" ${attrs}>${esc(value)}</textarea>`
      : `<input value="${esc(value)}" ${attrs} ${f.kind === 'integer' ? 'inputmode="numeric"' : f.kind === 'address' ? 'list="known"' : ''}>`
  return `<label class="field ${f.kind}"><span>${esc(f.name)} <em>${esc(f.type)}${f.optional ? ', may be empty' : ''}</em></span>
    <small id="${group}-${i}-hint" ${empty ? 'class="bad"' : ''}>${empty ? `${esc(f.name)} is empty. The contract needs it.` : note || esc(hint(f, value, group === 'call' ? state.loaded?.token : undefined))}</small>${control}</label>`
}
const form = (fields: Field[], values: Inputs, group: string, notes: string[] = []) =>
  `<div class="fields">${fields.map((f, i) => input(f, i, values[i], group, notes[i])).join('')}</div>`
const button = (id: string, text: string, kind = 'go') =>
  `<button class="${kind}" id="${id}" ${state.busy ? 'aria-disabled="true"' : ''}>${state.busy === id ? 'Working…' : text}</button>`
const callerField = () => `<label class="field"><span>Caller <em>any account</em></span>
  <input id="caller" value="${esc(state.caller)}" list="known" autocomplete="off" spellcheck="false">
  <small>No key needed. Paste any address.</small></label>`
const status = () => `<p class="status ${state.error ? 'bad' : ''}" role="status">${esc(state.error || state.note)}</p>`
const pick = () => `<label class="drop"><input type="file" id="file" accept=".wasm,.stuntnet">
  <svg width="79" height="88" viewBox="0 0 79 88" aria-hidden="true" stroke="currentColor" stroke-width="3" fill="none"><path d="M9 3H48L70 25V84H9ZM48 3V25H70M39 36V68M25 54L39 68L53 54"/></svg>
  <b>Drop a .wasm here</b><span>or choose a file</span></label>
  <form class="paste"><label for="address">Or paste a contract address</label>
    <input id="address" value="${esc(state.address)}" placeholder="C…" list="contracts" autocomplete="off" spellcheck="false">
    ${button('open', 'Open', 'second')}</form>`
const lists = () => `<datalist id="known"><option value="${holders[0]}">A large USDC holder</option>${options()}</datalist>
  <datalist id="contracts">${options()}</datalist>`
const options = () => known.map(k => `<option value="${k.address}">${k.name}</option>`).join('')

const caller = () => `<details class="caller"><summary><span>Act as <b id="who">${esc(short(state.caller))}</b> · any account</span></summary>
  ${callerField()}</details><p class="fine">Signatures are not checked here.</p>`

function home() {
  if (state.broken) return `<main class="hero home"><div class="intro"><span class="tag label">Shared copy</span>
    <h1 tabindex="-1">This copy did not open.</h1><p class="lead">${esc(state.broken)} Ask for a new link, or start with a fresh copy of mainnet.</p>
    <div class="actions">${button('fresh', 'Start fresh ' + arrow)}</div></div><div class="pick">${network(true, 'The shared copy could not be read', 'Nothing opened')}</div></main>`
  const p = state.pending
  const reading = { sample: 'Reading the pool…', file: 'Reading your contract…', open: 'Reading the contract…', restore: 'Opening the shared copy…' }[state.busy]
  const body = p ? `<div class="intro"><span class="tag label">Set up your contract</span><h1 class="file" tabindex="-1">${esc(p.name)}</h1>
      <p class="lead">This contract asks for ${p.fields.length === 1 ? 'one value' : p.fields.length + ' values'} when it is created.</p>
      <div class="actions">${button('create', 'Put it on the copy')}${button('cancel', 'Use another file', 'second')}${status()}</div></div>
      <div class="setup">${form(p.fields, p.typed, 'setup')}${caller()}</div>`
    : `<div class="intro"><span class="tag label">Workbench</span><h1 tabindex="-1">${reading ?? 'Drop your contract.'}</h1>
      <p class="lead">Run your .wasm as any account, against mainnet’s real pools and balances. Testnet has none of them.</p>
      <div class="actions">${button('sample', 'Try our sample contract ' + arrow)}${status()}</div></div>
      <div class="pick">${reading ? network(false, 'Balances and contract code') : pick()}</div>`
  return `<main class="hero home">${body}${lists()}</main>${connectPanel()}`
}

/** What the last call did, or what is about to happen. */
function outcome() {
  const o = state.outcome, own = sentence()
  if (state.busy === 'run') return { tag: 'Running', title: 'Running…', text: 'In your private copy.', more: '' }
  if (!o) {
    if (state.undone) return { tag: 'Restored', title: 'Undone.', text: esc(state.undone), more: '' }
    return {
      tag: state.shared ? 'Shared copy' : 'Your copy', title: 'Ready to call.', more: '',
      text: own === 'swap_with_floor' ? 'The sample sells only above its floor price. A large sale moves this small pool below it.'
        : 'The result and the balances it changes will show here, beside mainnet’s.'
    }
  }
  if (o.problem) {
    const { title, detail, raw } = o.problem
    const below = own && detail.startsWith('BelowFloor')
    return {
      tag: 'Refused', bad: true, title: below ? 'Below the floor price.' : title + '.',
      text: `${below ? esc(title) + '. ' : ''}<b>${esc(detail ? detail + '. ' : '')}</b>Nothing changed.`,
      more: `<details><summary>Original error</summary><code>${esc(raw)}</code></details>`
    }
  }
  if (o.value === undefined) {
    return { tag: 'Success', title: o.text, text: 'This older copy did not save the return value.', more: '' }
  }
  const quote = own === 'quote' && o.scaled
  const title = quote ? quote + ' XLM per USDC' : o.hint ?? o.value
  const detail = o.scaled && !quote ? `<small>${o.scaled} at 7 decimals</small>` : `<span class="raw">Raw result ${esc(o.value)}</span>`
  return {
    tag: 'Success', title, long: title.length > 26,
    text: `${o.rows.length && !o.text.startsWith('Returned') ? esc(o.text) + '. ' : ''}${detail}`,
    more: o.events.length ? `<details><summary>${o.events.length} event${o.events.length > 1 ? 's' : ''}</summary><ul>${o.events.map(e =>
      `<li><b>${esc(e.topics)}</b> from ${esc(e.from)}<br><code>${esc(e.data)}</code></li>`).join('')}</ul></details>` : ''
  }
}
function result() {
  const { tag, title, text, more, bad, long } = outcome()
  return `<div class="result ${bad ? 'bad' : ''}" role="status"><span class="tag">${tag}</span>
    <h2 class="returned ${long ? 'long' : ''}">${esc(title)}</h2><p>${text}</p>${more}</div>`
}
function balances() {
  const { rows, mainnet: m, reading } = state
  if (!rows.length) return ''
  const source = m && (m.ledger === m.lastLedger ? `ledger ${ledger(m.ledger)}` : `ledgers ${ledger(m.ledger)} to ${ledger(m.lastLedger)}`)
  return `<table><caption class="tag">${state.pool && sentence() ? 'Soroswap balances' : 'Balances touched'}</caption>
    <thead><tr><th>Asset</th><th>Your copy</th><th>Mainnet</th></tr></thead>
    <tbody>${rows.map(r => `<tr><th>${esc(r.who.replace('Soroswap pool', 'Pool'))} ${esc(r.symbol)}</th>
      <td><small>${r.before === r.after ? '' : `<span class="was">was </span>${r.before}`}</small> <b>${r.after}</b></td>
      <td class="onmain">${m?.values[cell(r)] ?? (reading === 'failed' ? 'not read' : '…')}</td></tr>`).join('')}</tbody></table>
    <p class="source" role="status">${reading === 'now' ? 'Reading mainnet again…'
      : reading === 'failed' ? m ? `Mainnet could not be read again. Saved values from ${source}, ${clock(m.at)}` : 'Mainnet could not be read.'
      : m ? `Mainnet read at ${source}, ${clock(m.at)}` : ''}</p>`
}
function testnet() {
  const t = state.testnet
  if (!t) return ''
  const link = (kind: string, id: string) =>
    `<a href="https://stellar.expert/explorer/testnet/${kind}/${id}" target="_blank" rel="noreferrer">${kind === 'tx' ? id.slice(0, 8) + '… ↗' : id}</a>`
  if (t.done) {
    const d = t.done
    return `<section class="testnet"><div class="intro"><span class="tag label">Stellar testnet</span><h2 id="on-testnet" tabindex="-1">It’s on testnet.</h2>
      <p>The same file, on Stellar’s public practice network. Check the contract and its transactions.</p>
      <div class="actions"><a class="go" href="https://stellar.expert/explorer/testnet/contract/${d.contract}" target="_blank" rel="noreferrer">View on Stellar Expert ↗</a>${button('testnet', 'Deploy again', 'second')}</div></div>
      <dl class="receipt"><div><dt class="tag">Contract</dt><dd class="id">${link('contract', d.contract)}</dd></div>
      <div><dt>Upload</dt><dd>${link('tx', d.upload)}</dd></div><div><dt>Creation</dt><dd>${link('tx', d.create)}</dd></div>
      ${d.call ? `<div><dt>Call · ${esc(d.call.fn)}</dt><dd>${link('tx', d.call.hash)}</dd></div><div><dt>It answered</dt><dd>${amount(BigInt(d.call.value.replaceAll(',', '')))} XLM per USDC</dd></div>` : ''}</dl></section>`
  }
  const working = state.busy === 'publish'
  return `<section class="testnet"><div class="intro"><span class="tag label">Stellar testnet</span><h2 id="to-testnet" tabindex="-1">Deploy the same file.</h2>
      <p>To Stellar’s public practice network, from throwaway account ${short(t.account)}. It was made in this tab and is never stored. ${t.changed.some(Boolean)
        ? 'Testnet has its own contracts, so the marked values were changed for it. Prices there are play prices.' : ''}</p>
      <div class="actions">${button('publish', 'Deploy ' + arrow)}</div>
      ${t.steps.length ? `<ol class="steps" role="status">${t.steps.map((s, i) => `<li>${esc(s)}${working && i === t.steps.length - 1 ? '…' : ''}</li>`).join('')}</ol>` : ''}
      ${t.error ? `<p class="status" role="alert">${esc(t.error)}.</p>` : ''}</div>
    ${t.fields.length ? form(t.fields, t.values, 'testnet', t.changed.map(c => c ? 'Changed for testnet' : '')) : ''}</section>`
}
const connectPanel = () => `<section class="connect" id="connect"><div><h2>Connect your app</h2>
  <p>The local server starts its own fresh copy for scripts and the Stellar CLI. Start it in the Stuntnet repository, then point the JS SDK at it.</p></div>
  <pre tabindex="0"><code><b>npm start -w rpc</b>

const server = new rpc.Server('http://127.0.0.1:8545', { allowHttp: true })
const { passphrase } = await server.getNetwork()</code></pre></section>`

const runLabel = () => (sentence() && state.outcome?.problem ? `Retry with ${esc(state.sell)} USDC ` : 'Run call ') + arrow
function amountField() {
  const field = `<span class="money"><input id="sell" value="${esc(state.sell)}" inputmode="decimal" list="amounts" autocomplete="off" aria-label="Amount in USDC" aria-describedby="raw">USDC</span>`
  return `<p class="amount">${sentence() === 'quote' ? `Price for ${field}in XLM` : `Sell ${field}for XLM`}</p>
    <p class="fine" id="raw">${rawAmount()}</p><datalist id="amounts"><option value="5,000"><option value="100"></datalist>`
}
function rawAmount() {
  const raw = stroops(state.sell)
  return raw ? `The contract gets ${raw.toLocaleString('en-US')}` : 'Enter an amount above zero, such as 100 or 2.5'
}

function bench() {
  const c = state.loaded!, f = c.fns.find(f => f.name === state.fn)!
  const undoable = state.steps.some(s => !s.bad)
  const where = c.own ? state.shared ? 'Shared copy' : 'Only in your copy' : 'On mainnet'
  return `<main class="bench">
  <div class="between title"><div><span class="tag">Workbench / ${where}</span><h1 tabindex="-1">${esc(c.name)}</h1></div>
    <details class="other"><summary>Another contract</summary><div>${pick()}${button('sample', 'Our sample contract', 'second')}</div></details></div>
  <div class="workspace">
  <section class="call">
    <label class="tag" for="fn">Function</label>
    <select id="fn">${c.fns.map(({ name }) => `<option ${name === f.name ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>
    ${f.doc ? `<p class="fine doc">${esc(f.doc.replaceAll('`', ''))}</p>` : ''}
    ${sentence() ? amountField() : f.fields.length ? form(f.fields, values(f), 'call') : ''}
    ${button('run', runLabel())}
    ${caller()}
  </section>
  <section class="timeline"><h2 class="tag">Copy history</h2>
    <ol>${state.steps.map(s => `<li class="${s.bad ? 'bad' : ''}"><b>${esc(s.title)}</b> · <span>${esc(s.text)}</span></li>`).join('') || '<li><span>No changes yet.</span></li>'}</ol>
    <p class="fine">${state.info ? `Copied from mainnet at ledger ${ledger(state.info.ledger)}, ${clock(state.info.time)}. ` : ''}<span class="whole" title="${c.address}">Contract ${short(c.address)}</span></p>
  </section>
  <section class="results">
    ${result()}${balances()}
    <div class="actions">${undoable ? button('undostep', 'Undo last change', 'second') + button('share', 'Share this copy', 'second') + button('reset', 'Reset copy', 'second') : ''}
      ${button('testnet', 'Deploy to testnet ' + arrow, 'go deploy')}</div>
    ${status()}
    ${state.link ? `<label class="field"><span>Copy this link</span><input readonly value="${esc(state.link)}"></label>` : ''}
  </section></div>
  </main>${testnet()}
  <p class="report"><b>Found a bug in someone else’s contract?</b> Report it privately to its team first.</p>
  ${connectPanel()}${lists()}`
}
export const view = () => state.loaded ? bench() : home()

const slot = () => state.loaded!.address + state.fn
function values(f: { fields: Field[] }) {
  return state.typed[slot()] ??= f.fields.map(x =>
    x.kind === 'address' && /^(from|to|id|seller|user|owner|caller|account|spender)$/.test(x.name) ? null : x.value)
}
function show(c: Loaded, fn = c.fns[0]?.name) {
  if (!fn) throw Error('This contract has no functions to call')
  Object.assign(state, { loaded: c, fn, outcome: undefined, rows: [], mainnet: undefined, reading: '', testnet: undefined, pending: undefined, note: '', undone: '' })
}
function added(c: Loaded) {
  state.steps.push({ title: 'New contract ' + c.name, text: 'Put on your copy' })
}

async function act(id: string, work: () => Promise<boolean | void>) {
  if (state.busy) return
  Object.assign(state, { busy: id, error: '', note: '', link: '', undone: '', missing: '' })
  paint()
  const slow = setTimeout(() => { state.note = 'The public Stellar server is slow right now. Still reading.'; paint() }, 9000)
  let moved: boolean | void = false
  try {
    moved = await work()
  } catch (e) {
    state.error = trouble(e)
  }
  clearTimeout(slow)
  if (state.note.startsWith('The public')) state.note = ''
  state.busy = ''
  paint(!!moved)
  if (state.missing) document.getElementById(state.missing)?.focus()
  if ((id === 'testnet' || id === 'publish') && !state.error && !state.missing) {
    const h = document.querySelector<HTMLElement>('.testnet h2')
    h?.focus({ preventScroll: true })
    h?.closest('section')!.scrollIntoView({ block: 'nearest' })
  }
  if (queued !== undefined) {
    const world = queued
    queued = undefined
    if (location.hash === '#w=' + world) enter(world)
  }
}

async function start() {
  state.info ??= await run('bench')
}
async function take(name: string, wasm: Uint8Array) {
  if (state.broken) {
    state.broken = ''
    paint()
  }
  const fields = await run('constructorFields', wasm)
  if (fields.length) {
    Object.assign(state, { loaded: undefined, pending: { name, wasm, fields, typed: fields.map(f => f.kind === 'address' && /^(owner|admin)$/.test(f.name) ? null : f.value) } })
    return true
  }
  await start()
  const c = await run('deploy', { wasm, as: state.caller, typed: [], name })
  show(c)
  added(c)
  return true
}
async function file(f: File) {
  if (!f.name.endsWith('.stuntnet')) return take(f.name, new Uint8Array(await f.arrayBuffer()))
  const origin = location.hash
  const encoded = await f.text()
  if (location.hash === origin) return restore(encoded)
}
async function restore(encoded?: string, resume = false) {
  const open = async () => {
    if (!resume && encoded !== undefined) {
      const origin = location.hash
      const preview = await run('previewWorld', encoded)
      if (location.hash !== origin) return
      if (preview) {
        displayReport(preview, encoded)
        return
      }
    }
    return run('openWorld', encoded)
  }
  const opened = await open().catch(e => {
    const reason = unreachable(e) ? trouble(e) : 'The copy is damaged or was made by another version.'
    if (state.loaded || state.pending || state.info) state.error = reason + ' Your copy is unchanged.'
    else state.broken = reason
  })
  if (!opened) return true
  entered = resume ? undefined : encoded
  const { info, steps, loaded, outcome, rows, caller, fn } = opened
  Object.assign(state, { info, steps, broken: '', typed: {}, built: {}, sample: '', pool: '', shared: true, loaded: undefined, pending: undefined })
  if (loaded) {
    show(loaded, loaded.fns.find(f => f.name === fn)?.name)
    state.built[loaded.address] = opened.typed
    if (caller) state.caller = caller
    if (outcome || rows.length) {
      Object.assign(state, { outcome, rows })
      if (rows.length) void compare()
    }
  }
  if (!rows.length && !resume) refreshPrice()
  state.note = steps.length ? 'You opened a shared copy. Its changes are listed here.' : 'You opened a shared copy without changes.'
  return true
}
/** Read the same balances from mainnet as it is now. */
async function compare() {
  const { rows } = state
  state.reading = 'now'
  refreshPrice()
  const m = await run('onMainnet', rows).catch(() => undefined)
  if (state.rows !== rows) return
  state.reading = m ? '' : 'failed'
  if (m) state.mainnet = { ...m, values: Object.fromEntries(rows.map((r, i) => [cell(r), m.values[i]])) }
  paint()
}
/** The sample always shows the caller's and the pool's balances, changed or not. */
async function sampleRows(changed: Row[] = []) {
  if (!state.pool) return changed
  const all = await run('sampleRows', { caller: state.caller.trim(), pool: state.pool }).catch(() => [])
  const moved = new Map(changed.map(r => [cell(r), r]))
  const rows = all.map(r => moved.get(cell(r)) ?? r)
  return [...rows, ...changed.filter(r => !rows.includes(r))]
}

const actions: Record<string, () => Promise<boolean | void>> = {
  async sample() {
    const { loaded, typed, pool, info } = await run('sample')
    Object.assign(state, { info, sample: loaded.address, pool, caller: holders[0], sell: large })
    state.built[loaded.address] = typed
    show(loaded, 'swap_with_floor')
    added(loaded)
    state.rows = await sampleRows()
    void compare()
    return true
  },
  async open() {
    await start()
    const c = await run('contract', state.address.trim())
    show(c)
    return true
  },
  async create() {
    const { name, wasm, fields } = state.pending!
    const typed = resolveInputs(state.pending!.typed)
    if (need('setup', fields, typed)) return
    await start()
    const c = await run('deploy', { wasm, as: state.caller.trim(), typed, name })
    state.built[c.address] = typed
    show(c)
    added(c)
    return true
  },
  async fresh() {
    history.replaceState(null, '', '#workbench')
    location.reload()
  },
  async cancel() { state.pending = undefined; return true },
  async run() {
    const c = state.loaded!, f = c.fns.find(f => f.name === state.fn)!, own = sentence()
    const as = state.caller.trim(), { sell } = state
    let typed = resolveInputs(values(f))
    if (own) {
      const raw = stroops(sell)
      if (!raw) throw Error('the amount must be above zero, such as 100 or 2.5')
      typed = own === 'quote' ? [String(raw)] : [as, String(raw)]
    } else if (need('call', f.fields, typed)) return
    state.outcome = undefined
    const outcome = await run('run', { id: c.address, fn: f.name, typed, as })
    state.outcome = outcome
    const title = own === 'swap_with_floor' ? `Sell ${sell} USDC` : own ? `Price for ${sell} USDC` : f.name
    const text = own === 'quote' && outcome.scaled ? `Returned ${outcome.scaled} XLM per USDC` : outcome.text
    state.steps.push({ title, text, bad: !!outcome.problem, rows: outcome.rows })
    if (own && outcome.problem && sell === large) state.sell = '100'
    if (outcome.problem && !own) state.rows = []
    else state.rows = own ? await sampleRows(outcome.rows) : outcome.rows
    if (state.rows.length) void compare()
  },
  async undostep() {
    await run('undoStep')
    const i = state.steps.findLastIndex(s => !s.bad)
    const [undone] = state.steps.splice(i)
    state.outcome = undefined
    state.undone = `Undone: ${undone.title}. Your copy is as it was before.`
    return stillThere(undone.rows?.map(r => ({
      ...r, after: r.before,
      who: r.who === 'Caller' && r.address !== state.caller.trim() ? 'Account ' + short(r.address) : r.who
    })))
  },
  async reset() {
    await run('reset')
    Object.assign(state, { steps: [], outcome: undefined, undone: 'Your copy is back to how it was read from mainnet.' })
    return stillThere()
  },
  async share() {
    const world = await run('share')
    const link = location.href.split('#')[0] + '#w=' + world
    if (link.length <= longest) {
      const copied = await navigator.clipboard?.writeText(link).then(() => true, () => false)
      if (copied) state.note = `Link copied (${Math.ceil(link.length / 1000)} KB). It opens this copy on any device.`
      else {
        state.link = link
        state.note = 'The clipboard is unavailable. Copy the link below.'
      }
      return
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([world]))
    a.download = 'copy.stuntnet'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    state.note = 'Too much changed for a link, so it was saved as copy.stuntnet. Drop that file on this page to open it.'
  },
  async testnet() {
    const c = state.loaded!
    const p = await run('prepare', { id: c.address, typed: state.built[c.address] ?? [], as: state.caller.trim() })
    state.testnet = { ...p, steps: [], error: '' }
  },
  async publish() {
    const t = state.testnet!
    if (need('testnet', t.fields, t.values)) return
    Object.assign(t, { steps: [], error: '' })
    try {
      t.done = await run('publish', {
        wasm: t.wasm!, typed: t.values,
        call: state.loaded!.address === state.sample ? { fn: 'quote', typed: [hundred] } : undefined
      }, step => { t.steps.push(step); paint() })
    } catch (e) { t.error = (e as Error).message.replace(/\.$/, '') }
  }
}
/** Undoing a deployment removes the contract that was open. */
async function stillThere(restored: Row[] = []) {
  const c = state.loaded!
  if (c.own && !await run('contract', c.address).catch(() => undefined)) {
    Object.assign(state, { loaded: undefined, testnet: undefined, rows: [], note: state.undone, undone: '' })
    return true
  }
  state.rows = sentence() ? await sampleRows(restored) : restored
  if (state.rows.length) void compare()
}

let entered: string | undefined
let queued: string | undefined
export function enter(world?: string) {
  if (state.busy) {
    queued = world
    return
  }
  if (world === undefined || world === entered) return
  void act('restore', () => restore(world))
}
export async function resume(encoded: string | undefined, testnet: boolean) {
  await act('restore', () => restore(encoded, true))
  if (testnet && !state.error && !state.broken && state.loaded) await act('testnet', actions.testnet)
}

export function connect(app: HTMLElement, render: (moved?: boolean) => void, price: () => void, report: typeof displayReport) {
  displayReport = report
  paint = render
  refreshPrice = price
  app.addEventListener('click', e => {
    const b = (e.target as Element).closest('button')
    if (!b) return
    if (actions[b.id]) {
      e.preventDefault()
      void act(b.id, actions[b.id])
    }
  })
  app.addEventListener('input', e => {
    const el = e.target as HTMLInputElement
    if (el.id === 'caller') {
      state.caller = el.value
      for (const input of app.querySelectorAll<HTMLInputElement>('[data-caller]')) input.value = el.value
      document.getElementById('who')!.textContent = short(el.value)
    }
    if (el.id === 'sell') {
      state.sell = el.value
      document.getElementById('raw')!.textContent = rawAmount()
      document.getElementById('run')!.innerHTML = runLabel()
    }
    if (el.id === 'address') state.address = el.value
    const { group, i } = el.dataset
    if (!group) return
    const n = Number(i), t = state.testnet
    const [fields, typed] = group === 'setup' ? [state.pending!.fields, state.pending!.typed]
      : group === 'testnet' ? [t!.fields, t!.values]
        : [state.loaded!.fns.find(f => f.name === state.fn)!.fields, state.typed[slot()]]
    typed[n] = el.value
    delete el.dataset.caller
    if (group === 'testnet') t!.changed[n] = false
    state.missing = ''
    el.removeAttribute('aria-invalid')
    const small = document.getElementById(el.id + '-hint')!
    small.className = ''
    small.textContent = hint(fields[n], el.value, group === 'call' ? state.loaded!.token : undefined)
  })
  app.addEventListener('change', e => {
    const el = e.target as HTMLInputElement
    if (el.id === 'fn') {
      if (state.busy) el.value = state.fn
      else {
        Object.assign(state, { fn: el.value, outcome: undefined, error: '', note: '', undone: '' })
        paint()
      }
    }
    const f = el.id === 'file' && el.files?.[0]
    if (f) void act('file', () => file(f))
  })
  const active = () => !!app.querySelector('.home, .bench')
  addEventListener('dragover', e => { if (active()) e.preventDefault() })
  addEventListener('drop', e => {
    if (!active()) return
    e.preventDefault()
    const f = e.dataTransfer?.files[0]
    if (f) void act('file', () => file(f))
  })
}
