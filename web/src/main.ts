import '@fontsource-variable/archivo/wdth.css'
import './style.css'
import { run } from './client.ts'
import { clock, escapeHtml, ledger, rate, trouble } from '../../shared/format.ts'
import type { Reading } from './price.ts'
import './start.css'
import { connectStart } from './start.ts'
import { showReport, type Preview } from './report.ts'
import { mark } from './art.ts'
import * as incident from './incident.ts'
import * as workbench from './workbench.ts'

const title = document.title
const app = document.querySelector<HTMLDivElement>('#app')!
let mainnet: Reading | undefined
let showingReport = false
declare const __START__: string
const source = (r: Reading) => `Read from mainnet at ledger ${ledger(r.ledger)}, ${clock(r.at)}`
let priceError = ''
function price() {
  const r = mainnet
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
    mainnet = r
    priceError = ''
  } catch (e) {
    if (request !== id) return
    priceError = trouble(e)
  }
  refreshStrip()
}

const onBench = () => !showingReport && (location.hash === '#workbench' || location.hash.startsWith('#w='))

const onIncident = () => location.hash === '#comet' || location.hash === '#swap'

const header = (links: string) => `<header class="bar"><a class="mark" href="#">${mark}Stuntnet</a><nav>${links}</nav></header>`
function render(moved = false) {
  const bench = onBench()
  const { id: focused, tagName } = document.activeElement ?? {}
  const caret = (document.activeElement as HTMLInputElement | null)?.selectionStart
  const unfolded = moved ? [] : [...app.querySelectorAll('[open] > summary')].map(s => s.textContent)
  document.title = bench ? 'Workbench · Stuntnet' : onIncident() ? 'August replay · Stuntnet' : title
  app.innerHTML = header(`<a href="#comet" ${onIncident() ? 'aria-current="page"' : ''}>August replay</a><a href="#workbench" ${bench ? 'aria-current="page"' : ''}>Workbench</a>`)
    + (bench ? workbench.view() : onIncident() ? incident.view() : __START__)
    + (bench || onIncident() ? strip() : '')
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

function report(preview: Preview, encoded?: string) {
  showingReport = true
  document.title = 'Saved run · Stuntnet'
  app.innerHTML = header('<a href="#connect">Add agent</a><a href="#next">Next steps ↓</a>')
  showReport(app, preview, encoded, testnet => {
    showingReport = false
    history.pushState(null, '', '#workbench')
    render(true)
    void refreshPrice('quote')
    void workbench.resume(encoded, testnet)
  })
  scrollTo(0, 0)
  app.querySelector('h1')?.focus({ preventScroll: true })
}

async function enter(moved = false) {
  const id = ++request
  showingReport = false
  if (onIncident()) {
    render(moved)
    return incident.enter(location.hash === '#swap')
  }
  if (onBench()) {
    render(moved)
    if (location.hash === '#workbench') void refreshPrice('quote')
    return workbench.enter(location.hash.startsWith('#w=') ? location.hash.slice(3) : undefined)
  }
  // Start fetching the host alongside the page. A replay retries a failed load.
  void run('warm').catch(() => {
    const details = app.querySelector('#details')
    if (id === request && details) details.textContent = 'Could not load the replay engine. Run again to retry.'
  })
  if (location.hash === '#saved') {
    try {
      const saved = await run('previewWorld')
      if (!saved) throw Error('Missing trials')
      if (id === request) report(saved)
    } catch {
      if (id === request) app.innerHTML = header('<a href="#workbench">Workbench</a>') +
        '<main class="hero"><h1>The saved run did not open.</h1><a href="">Reload the page</a></main>'
    }
    return
  }
  render(moved)
  app.querySelector('a[href="#swap"]')!.addEventListener('pointerenter', incident.preload, { once: true })
  if (location.hash === '#connect') document.getElementById('connect')!.scrollIntoView()
}
app.addEventListener('click', e => {
  if ((e.target as Element).closest('#reread')) void refreshPrice()
})
addEventListener('hashchange', () => void enter(true))
incident.connect(app, moved => { if (onIncident()) render(moved) }, refreshStrip)
workbench.connect(app, moved => { if (onBench()) render(moved) }, refreshPrice, (preview, encoded) => {
  if (onBench()) report(preview, encoded)
})
connectStart(app)
void enter()
