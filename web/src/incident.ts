import { arrow, network } from './art.ts'
import { run } from './client.ts'
import type { Books, Same, Stage } from './comet.ts'
import { amount, clock, escapeHtml, ledger, trouble } from '../../shared/format.ts'

const state = {
  stage: undefined as Stage | undefined,
  old: undefined as Same | undefined,
  fixed: undefined as Same | undefined,
  /** Set while the original pool's last reading could not be renewed. */
  stale: false,
  /** The lines are drawn once, not on every repaint. */
  drawn: false,
  busy: '', slow: false, error: ''
}
let paint = (_moved?: boolean) => {}
let refreshStrip = () => {}

const link = (href: string, text: string) => `<a href="${href}" target="_blank" rel="noreferrer">${text}</a>`
const button = (id: string, text: string, busy: string) =>
  `<button class="go" id="${id}" ${state.busy ? 'aria-disabled="true"' : ''}>${state.busy === id ? busy : `${text} ${arrow}`}</button>`
const second = (id: string, text: string) =>
  `<button class="second" id="${id}" ${state.busy ? 'aria-disabled="true"' : ''}>${text}</button>`
const own = (kind: string, icon = '') => `<a class="${kind}" href="#workbench">Try your contract ${icon}</a>`
const whole = (v: bigint) => amount(v, 0)

/** What the original pool holds on mainnet now, for the white strip. */
export function reading() {
  const s = state.stage
  const text = !s ? state.error ? 'The original pool could not be read' : 'Reading the original pool…'
    : `The original pool ${state.stale ? 'last held' : 'now holds'} <b>${amount(s.original)} USDC</b>`
  return `<div role="status"><p class="strip-price">Mainnet &nbsp;/&nbsp; ${text}</p>
    <p class="fine">${s ? `${state.stale ? 'Mainnet could not be read again. Saved reading' : 'Read'} at ledger ${ledger(s.ledger)}, ${clock(s.at)}` : 'Comet BLND:USDC'}</p></div>`
}

// Both lines use this one scale. Its ends are printed beside the plot.
const top = 800_000, bottom = 670_000
const y = (v: bigint) => (top - Number(v / 10_000_000n)) / (top - bottom) * 100

function plot(before: Books, after: Books) {
  const line = (from: bigint, to: bigint) => `M0 ${y(from)}H25C45 ${y(from)} 50 ${y(to)} 70 ${y(to)}H100`
  const wrong = after.records !== after.held
  const fresh = wrong && !state.drawn
  if (wrong) state.drawn = true
  return `<div class="plot ${fresh ? 'draw' : ''}" aria-hidden="true">
    ${[800_000, 700_000].map(v => `<i class="tick" style="top:${(top - v) / (top - bottom) * 100}%"><span>${v / 1000}k</span></i>`).join('')}
    <div class="lines"><svg viewBox="0 0 100 100" preserveAspectRatio="none">
      <path class="held" d="${line(before.held, after.held)}"/>
      <path class="records ${wrong ? 'wrong' : ''}" d="${line(before.records, after.records)}"/></svg>
      <b style="top:${y(before.held)}%;left:0"></b><b style="top:${y(after.held)}%"></b><b class="${wrong ? 'wrong' : ''}" style="top:${y(after.records)}%"></b></div>
  </div>
  <p class="axis"><span>Before</span><span>Scale starts at 670,000, not zero</span><span>After</span></p>`
}

function meter() {
  const { stage, old, fixed } = state
  const head = (version: string) => `<div class="between"><span class="tag">${version}</span><span class="tag">USDC</span></div>`
  if (!stage) return `<section class="meter waiting">${head('Comet v1.0.0')}${network(!!state.error, 'Comet · USDC balance')}</section>`
  const { before } = stage, after = (fixed ?? old)?.after ?? before
  const wrong = after.records !== after.held
  return `<section class="meter">${head(fixed ? 'Comet v1.1.0, fixed' : 'Comet v1.0.0')}
    <div class="figures"><p class="${wrong ? 'wrong' : ''}">Pool records<strong id="records">${whole(after.records)}</strong></p>
      <p>Actual balance<strong id="held">${whole(after.held)}</strong></p></div>
    ${plot(before, after)}
    <div class="between sum"><span>Started at ${whole(before.held)}</span><b>Gap &nbsp;<span id="gap">${whole(after.held - after.records)}</span></b></div>
    <p class="scope">${fixed
      ? `The old code accepted it: ${whole(old!.after.records)} recorded, ${whole(old!.after.held)} held.`
      : 'One swap of 101,000 USDC. The August incident lost 717,518 USDC in total.'}</p></section>`
}

function words() {
  const { stage, old, fixed, error } = state
  if (!stage) return error
    ? { title: 'Couldn’t read the pool.', text: escapeHtml(error), actions: button('retry', 'Read it again', 'Reading…') + own('second') }
    : { title: 'Reading the pool…', text: 'Fetching Comet’s code and mainnet’s balances for your private copy. Nothing is sent for execution.', actions: '<a class="second" href="#">Cancel</a>' }
  if (fixed) return {
    title: 'The fix refused it.',
    text: `<b>${escapeHtml(fixed.errorName ?? fixed.error ?? '')}</b> · Comet v1.1.0 rejected the same swap. Both balances stayed put.`,
    actions: own('go', arrow) + second('again', 'Start over')
  }
  if (old) {
    const gap = whole(old.after.held - old.after.records)
    return {
      title: `${gap} USDC apart.`,
      text: `Comet accepted the swap. It now prices trades as if it held ${gap} fewer USDC.`,
      actions: button('fixed', 'Try the fixed code', 'Trying…') + second('again', 'Undo swap')
    }
  }
  return {
    title: 'Same coin in and out.',
    text: 'The pool’s records match its balance. Swap 101,000 USDC for the same token and see what this code does.',
    actions: button('same', 'Swap USDC for USDC', 'Swapping…')
  }
}

export function view() {
  const { title, text, actions } = words()
  const note = state.stage && state.error ? state.error
    : state.slow && (state.busy || !state.stage) ? 'The public Stellar server is slow right now. Still reading.' : ''
  return `<main class="hero incident">
    <div class="intro"><span class="tag label">August replay &nbsp;/&nbsp; USDC → USDC</span>
      <h1 tabindex="-1">${title}</h1><p class="lead">${text}</p>
      <div class="actions">${actions}<p class="status" role="status">${escapeHtml(note)}</p></div></div>
    ${meter()}
    <p class="fine about">A fresh pool in your copy, running Comet’s own code and filled by hand with the reserves from before the incident. It is not the historical ledger.
      ${link('https://github.com/Stellar-Light/stellarlight/pull/2016', 'Loss report')} · ${link('https://github.com/CometDEX/comet-contracts-v1/pull/12', 'Fix')}</p>
  </main>`
}

let building: Promise<void> | undefined
function build(fresh = false) {
  if (building) return building
  state.error = ''
  const timer = setTimeout(() => { state.slow = true; paint() }, 9000)
  return building = run('comet', fresh).then(s => {
    state.stage = s
    state.stale = false
  }, e => {
    building = undefined
    throw e
  }).finally(() => { clearTimeout(timer); state.slow = false })
}
export function preload() {
  void build().catch(e => { state.error = trouble(e) })
}
async function act(id: string, work: () => Promise<void>) {
  if (state.busy) return
  Object.assign(state, { busy: id, error: '' })
  paint()
  let moved = true
  try {
    await work()
  } catch (e) {
    state.error = trouble(e)
    moved = false
  }
  state.busy = ''
  paint(moved)
  if (wanted && moved) enter(true)
}
/** Read the original pool again, to show that our swap did not reach it. */
async function recheck() {
  const now = await run('original').catch(() => undefined)
  if (!state.stage) return
  state.stale = !now
  Object.assign(state.stage, now)
  refreshStrip()
}

const actions: Record<string, () => Promise<void>> = {
  async retry() { await build(true) },
  async same() {
    wanted = false
    await build()
    const r = await run('same', 'old')
    if (!r.ok) throw Error(r.error)
    state.old = r
    state.drawn = false
    void recheck()
  },
  async fixed() {
    const r = await run('same', 'fixed')
    if (r.ok) throw Error('The fixed code accepted the swap')
    state.fixed = r
    void recheck()
  },
  async again() {
    state.stage!.before = await run('undoSame')
    state.old = state.fixed = undefined
  }
}
/** The start screen asked for the swap while the pool was still being read. */
let wanted = false
/** The start screen's button swaps at once. The header link shows the pool before. */
export function enter(swap: boolean) {
  // A preload can have finished long before the visitor opened the replay.
  if (state.stage && (!swap || state.old)) void recheck()
  wanted = swap && !!state.busy
  if (swap) { if (!state.old) void act('same', actions.same) }
  else if (state.old) void act('again', actions.again)
  else if (!state.stage) void act('retry', () => build())
}
export function connect(app: HTMLElement, render: (moved?: boolean) => void, strip: () => void) {
  paint = render
  refreshStrip = strip
  app.addEventListener('click', e => {
    const id = (e.target as Element).closest('.incident button')?.id
    if (id && actions[id]) void act(id, actions[id])
  })
}
