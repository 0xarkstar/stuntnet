import '@fontsource-variable/archivo/wdth.css'
import './style.css'
import { run } from './client.ts'
import { amount, clock, escapeHtml, ledger, rate, short, trouble } from './format.ts'
import type { Reading, Sale, World } from './whale.ts'
import { arrow, machine, mark } from './art.ts'
import * as incident from './incident.ts'
import * as workbench from './workbench.ts'

const title = document.title
const app = document.querySelector<HTMLDivElement>('#app')!
const state = {
  view: 'start' as 'start' | 'whale' | 'sold',
  world: undefined as World | undefined,
  sale: undefined as Sale | undefined,
  /** Latest reading of real mainnet. */
  mainnet: undefined as Reading | undefined,
  check: '' as '' | 'reading' | 'done' | 'failed',
  undone: undefined as bigint | undefined,
  busy: false, slow: false, error: ''
}
let loading: Promise<World> | undefined

const explorer = (address: string) => {
  const kind = address.startsWith('C') ? 'contract' : 'account'
  return `<a class="whole" href="https://stellar.expert/explorer/public/${kind}/${address}" target="_blank" rel="noreferrer" title="${address}">${short(address)}</a>`
}
const source = (r: Reading) => `Read from mainnet at ledger ${ledger(r.ledger)}, ${clock(r.at)}`
const status = () => {
  const text = state.error || (state.busy && state.slow
    ? 'The public Stellar server is slow right now. Still reading.' : '')
  return `<p class="status" role="status">${escapeHtml(text)}</p>`
}
const button = (id: string, text: string, busyText: string) =>
  `<button class="go" id="${id}" ${state.busy ? 'aria-disabled="true"' : ''}>${state.busy ? busyText : text}</button>`
const own = '<a class="second" href="#workbench">Try your contract</a>'

let priceError = ''
function price() {
  const r = state.mainnet
  const again = priceError ? ' <button class="second" id="reread">Read again</button>' : ''
  return `<div role="status"><p class="strip-price">Stellar mainnet &nbsp;/&nbsp; ${r
    ? `${priceError ? 'saved price, ' : ''}<b>1 USDC = ${rate(r.price)} XLM</b>`
    : priceError ? 'price unavailable' : 'reading the price…'}</p>
    <p class="fine">${escapeHtml(priceError)} ${r ? `Soroswap pool. ${source(r)}` : priceError ? '' : 'Soroswap pool'}${again}</p></div>`
}
const strip = () => `<footer class="strip" aria-label="Real mainnet">${onIncident() ? incident.reading() : price()}
  <p class="proof"><a href="https://github.com/0xarkstar/stuntnet/blob/main/docs/accuracy.md" target="_blank" rel="noreferrer">50 of 50</a> recorded mainnet transactions gave identical results here.</p></footer>`

function refreshStrip() {
  const footer = app.querySelector('.strip')
  if (footer) footer.outerHTML = strip()
}

let request = 0
async function refreshPrice(op: 'mainnet' | 'quote' = 'mainnet') {
  const id = ++request
  try {
    const r = await run(op)
    if (request !== id) return
    state.mainnet = r
    priceError = ''
  } catch (e) {
    if (request !== id) return
    priceError = trouble(e)
  }
  refreshStrip()
}

const views = {
  start: () => `<main class="hero poster">
    <div class="intro">
      <h1 tabindex="-1">Break it here, <br>not on mainnet.</h1>
      <p class="lead">Run your contract against Stellar mainnet’s real pools and balances, in a private copy in this tab.</p>
      <div class="choices">
        <div class="actions"><a class="go" href="#swap">Make the same swap ${arrow}</a>
          <a class="go outline" href="#workbench">Try your contract</a></div>
        <button class="second" id="whale" ${state.busy ? 'aria-disabled="true"' : ''}>${state.busy ? 'Finding you a whale…' : state.error ? 'Look for a whale again' : 'Make me a whale'}</button>
        ${status()}
      </div>
    </div>
    <figure>${machine()}<figcaption><b>25 August 2026:</b> a Stellar pool swapped USDC for USDC and lost <b>717,518 USDC.</b></figcaption></figure>
  </main>
  <div class="pitch"><p><b>Why not testnet?</b> It has none of mainnet’s pools, balances or prices.</p>
    <span>No install or wallet. Nothing is sent for execution on mainnet.</span></div>`,

  whale() {
    const w = state.world!
    return `<main class="stage whale">
      <h1 tabindex="-1">${state.undone ? 'Undone. You’re rich again.' : 'You’re a whale now.'}</h1>
      <p class="big">$${amount(w.usdc, 0)}</p>
      <p class="lead">${state.undone
        ? `The pool in your copy pays ${rate(state.undone)} XLM for 1 USDC again.`
        : `All in USDC. The account is real: ${explorer(w.address)}. Its owner won’t notice a thing.`}</p>
      <div class="actions">${button('sell', 'Sell all of it', 'Selling…')}
        <p class="aside">into ${explorer(w.pool)}, a real but small pool on Soroswap, holding about $${amount(w.poolUsdc, 0)}</p></div>
      ${status()}
    </main>`
  },

  sold() {
    const { sold, got, price } = state.sale!, real = state.mainnet ?? state.world!.mainnet
    const worth = got * 10_000_000n / state.world!.mainnet.price
    const checked = {
      '': '', reading: 'Checking mainnet again…',
      done: 'Checked again after your sale. ' + source(real),
      failed: `Could not check again. This is the saved price, read at ledger ${ledger(real.ledger)}, ${clock(real.at)}`
    }[state.check]
    const debris = [...rate(state.world!.mainnet.price)].map((c, i) => `<i style="--i:${i}">${c}</i>`).join('')
    return `<main class="sold">
      <div class="verdict">
        <h1 tabindex="-1">You sold $${amount(sold, 0)} for $${amount(worth, 0)}.</h1>
        <p class="lead">You got ${amount(got)} XLM from a small pool holding about $${amount(state.world!.poolUsdc, 0)}. A deeper one pays more.</p>
      </div>
      <section class="real"><h2>Mainnet</h2>
        <p>1 USDC buys</p>
        <p class="price">${rate(real.price)} <small>XLM</small></p>
        <p class="fine" role="status">${checked}</p>
      </section>
      <section class="copy"><h2>Your copy</h2>
        <p>1 USDC buys</p>
        <p class="price">${rate(price)} <small>XLM</small></p>
        <p class="fine">The same pool, after you.</p>
        <div class="debris" aria-hidden="true">${debris}</div>
      </section>
      <div class="actions">${button('undo', 'Undo it', 'Undoing…')}${own}${status()}</div>
    </main>`
  }
}

const onBench = () => location.hash === '#workbench' || location.hash.startsWith('#w=')

const onIncident = () => location.hash === '#comet' || location.hash === '#swap'

function render(moved = false) {
  const bench = onBench()
  const { id: focused, tagName } = document.activeElement ?? {}
  const caret = (document.activeElement as HTMLInputElement | null)?.selectionStart
  const unfolded = moved ? [] : [...app.querySelectorAll('[open] > summary')].map(s => s.textContent)
  document.title = bench ? 'Workbench · Stuntnet' : onIncident() ? 'August replay · Stuntnet' : title
  app.innerHTML = `<header class="bar"><a class="mark" href="#">${mark}Stuntnet</a>
    <nav><a href="#comet" ${onIncident() ? 'aria-current="page"' : ''}>August replay</a><a href="#workbench" ${bench ? 'aria-current="page"' : ''}>Workbench</a></nav></header>`
    + (bench ? workbench.view() : onIncident() ? incident.view() : views[state.view]())
    + (!bench && !onIncident() && state.view === 'sold' ? '' : strip())
  if (moved) {
    scrollTo(0, 0)
    app.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true })
    return
  }
  // A repaint keeps what is open and what has the focus.
  for (const s of app.querySelectorAll('details > summary')) {
    if (unfolded.includes(s.textContent)) (s.parentElement as HTMLDetailsElement).open = true
  }
  const target = focused ? document.getElementById(focused) : tagName === 'H1' && app.querySelector<HTMLElement>('h1')
  if (target) target.focus({ preventScroll: true })
  if (typeof caret === 'number') (target as HTMLInputElement | null)?.setSelectionRange?.(caret, caret)
}

function load() {
  return loading ??= run('load').then(world => {
    state.world = world
    state.mainnet = world.mainnet
    priceError = ''
    if (!state.busy) refreshStrip()
    return world
  }).catch(e => {
    loading = undefined
    // The price can still be read when no account is rich enough.
    if (e.message === 'No large holder found') void refreshPrice()
    else {
      priceError = trouble(e)
      if (!state.busy) refreshStrip()
    }
    throw e
  })
}

async function act(work: () => Promise<unknown>) {
  if (state.busy) return
  const paint = (moved = false) => { if (!location.hash.slice(1)) render(moved) }
  Object.assign(state, { busy: true, slow: false, error: '' })
  paint()
  const timer = setTimeout(() => { state.slow = true; paint() }, 8000)
  let moved = true
  try {
    await work()
  } catch (e) {
    state.error = trouble(e)
    moved = false
  }
  clearTimeout(timer)
  state.busy = false
  paint(moved)
}

async function recheck() {
  const { sale } = state
  state.check = 'reading'
  const reading = await run('mainnet').catch(() => undefined)
  if (sale !== state.sale) return
  if (reading) state.mainnet = reading
  state.check = reading ? 'done' : 'failed'
  if (state.view === 'sold' && !state.busy) refreshReal()
}
/** Replace only mainnet's panel, so the falling digits do not start again. */
function refreshReal() {
  const next = document.createElement('div')
  next.innerHTML = views.sold()
  app.querySelector('.real')?.replaceWith(next.querySelector('.real')!)
}

const actions: Record<string, () => Promise<unknown>> = {
  async whale() { await load(); state.view = 'whale' },
  async sell() {
    state.sale = await run('sell')
    state.view = 'sold'
    void recheck()
  },
  async undo() {
    const { usdc, price } = await run('undo')
    state.world!.usdc = usdc
    state.undone = price
    state.view = 'whale'
  }
}
/** Leave the whale. A sold balance is read again before the next one. */
function home() {
  if (state.sale) {
    state.sale = state.world = state.undone = loading = undefined
    state.check = ''
  }
  Object.assign(state, { view: 'start', error: '' })
}
app.addEventListener('click', e => {
  const target = e.target as Element
  const id = target.closest('button')?.id
  if (id === 'reread') return void refreshPrice()
  if (location.hash.slice(1)) return
  if (id && actions[id]) void act(actions[id])
  else if (target.closest('.mark') && state.view !== 'start' && !state.busy) {
    e.preventDefault()
    home()
    render(true)
    enter()
  }
})
function enter() {
  if (onIncident()) return incident.enter(location.hash === '#swap')
  if (onBench()) {
    void refreshPrice('quote')
    return workbench.enter(location.hash.startsWith('#w=') ? location.hash.slice(3) : undefined)
  }
  incident.preload()
  if (state.world) void refreshPrice()
  else void load().catch(() => {})
}
addEventListener('hashchange', () => {
  request++
  if (!location.hash.slice(1) && !state.busy) home()
  render(true)
  enter()
})
incident.connect(app, moved => { if (onIncident()) render(moved) }, refreshStrip)
workbench.connect(app, moved => { if (onBench()) render(moved) }, refreshPrice)
render()
enter()
