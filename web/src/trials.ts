import type { Trial, TrialOutcome } from '@stuntnet/core'
import type { Version } from './versions.ts'
import { usdc, xlm } from '../../core/known.ts'
import { amount, escapeHtml as esc, short } from '../../shared/format.ts'

export const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's')
const missed = ({ expect, outcome }: Trial) => expect && expect !== outcome.status
const clip = (s: string) => s.length > 90 ? s.slice(0, 89) + '…' : s
const units = (n: bigint) => amount(n, 7).replace(/\.?0+$/, '')

// Round displayed payouts to the nearest hundredth of XLM, retaining tiny amounts.
export const payout = (paid: bigint) => (paid < 100_000n ? units(paid) : amount(paid + 50_000n).replace(/\.00$/, '')) + ' XLM'

function argument(name: string, value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (/^[GC][A-Z2-7]{55}$/.test(text)) return short(text)
  if (!/^-?(0|[1-9]\d{0,38})$/.test(text)) return clip(text)
  const raw = BigInt(text).toLocaleString('en-US')
  if (/(deadline|timestamp|expiry|expires_at|unix_time)$/i.test(name) && /^[1-3]\d{9}$/.test(text)) {
    return raw + ' (' + new Date(Number(text) * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC)'
  }
  return raw
}

function action({ input, outcome, label }: Trial, version?: Version) {
  switch (input.kind) {
    case 'deploy':
    case 'call': {
      const fn = input.kind === 'call' ? input.fn : '__constructor'
      const spec = version?.functions.find(f => f.name === fn)
      const title = input.kind === 'call' ? fn : label && outcome.status === 'refused' ? 'Deploy · Agent · ' + label : 'Deploy contract'
      const args = Object.entries(input.args).map(([key, value]) => {
        const name = Array.isArray(input.args) ? spec?.inputs[Number(key)]?.name : key
        return (name ? name + ' ' : '') + argument(name ?? '', value)
      })
      return [title, ...args].join(' · ')
    }
    case 'advance': return 'Clock +' + count(input.seconds, 'second')
    case 'undo': return 'Undo'
    case 'reset': return 'Reset copy'
    case 'setBalance': return 'Set balance'
    case 'balance': return 'Read balance'
    case 'inspect': case 'inspectWasm': return 'Inspect contract'
    case 'catalog': return 'Read catalog'
  }
}

export function result(outcome: TrialOutcome) {
  if (outcome.status === 'refused') return outcome.errorName ?? clip(outcome.error ?? '')
  const value = outcome.value
  if (value == null) return ''
  return typeof value === 'string' ? clip(value) : clip(JSON.stringify(value))
}

function sale({ input, outcome }: Trial) {
  if (input.kind !== 'call' || outcome.status !== 'accepted') return
  const change = (asset: string) => BigInt(outcome.changes?.find(c => c.address === input.as && c.asset === asset)?.delta ?? 0)
  const sold = -change(usdc), paid = change(xlm)
  if (sold > 0n && paid > 0n) return { sold, paid }
}

function saved(trial: Trial) {
  const { input, outcome } = trial
  if (input.kind === 'deploy' && typeof outcome.value === 'string') return short(outcome.value)
  const trade = sale(trial)
  if (trade) return units(trade.sold) + ' USDC → ' + units(trade.paid) + ' XLM'
  if (input.kind === 'call') {
    const paid = outcome.changes?.find(c => c.address === input.as && c.asset === xlm && c.delta === outcome.value)
    if (paid && BigInt(paid.delta) > 0n) return units(BigInt(paid.delta)) + ' XLM'
  }
  return result(outcome)
}

interface Row {
  index: number, call: string, version?: Version, setup?: string, between: string, trial: Trial
  delay: number, afterTrade: boolean
}
interface Pair { before: Row, after: Row, why: string }

// Compare the seller's balance changes on the same route. A drop of at
// least 20% merits review even when acceptance was exactly as predicted.
function lowerRates(rows: Row[]) {
  const best = new Map<string, { sold: bigint, paid: bigint, step: number }>()
  const sales = rows.flatMap(row => {
    const { input } = row.trial
    const trade = sale(row.trial)
    if (!trade || input.kind !== 'call' || !row.version) return []
    const key = JSON.stringify([row.version.number, row.setup, input.fn, input.as])
    const baseline = best.get(key)
    if (!baseline || baseline.paid * trade.sold < trade.paid * baseline.sold) best.set(key, { ...trade, step: row.index + 1 })
    return [{ row, key, trade }]
  })
  const low = new Map<Row, string>()
  for (const { row, key, trade } of sales) {
    const baseline = best.get(key)!
    const expected = baseline.paid * trade.sold
    const loss = expected - trade.paid * baseline.sold
    if (5n * loss < expected) continue
    const percent = (100n * loss + expected / 2n) / expected
    low.set(row, `${percent}% less per USDC than the ${units(baseline.sold)} USDC sale (step ${baseline.step})`)
  }
  return low
}

// The next build can add parameters such as a minimum payout. Match the
// original arguments, including the caller, without interpreting the notes.
function counterpart(a: Row, b: Row) {
  if (a.index >= b.index || !a.version || !b.version || b.version.number <= a.version.number) return false
  const left = a.trial.input, right = b.trial.input
  if (left.kind === 'call' && right.kind === 'call') {
    if (a.delay !== b.delay || a.setup !== b.setup || left.fn !== right.fn || left.as !== right.as) return false
    return Object.entries(left.args).every(([key, value]) =>
      JSON.stringify(value) === JSON.stringify((right.args as Record<string, unknown>)[key]))
  }
  return left.kind === 'deploy' && right.kind === 'deploy' && left.as === right.as &&
    JSON.stringify(left.args) === JSON.stringify(right.args)
}

function comparisons(rows: Row[], total: number) {
  const pairs: Pair[] = []
  const focus = new Set<Row>()
  function pick(reason: (r: Row) => string | undefined, comparePayout = false) {
    for (const before of rows) {
      if (!before.version || before.version.number === total || focus.has(before)) continue
      const why = reason(before)
      if (!why) continue
      // Check the most recent file with this trial before looking for a change.
      const retries = rows.filter(r => counterpart(before, r))
      const last = Math.max(...retries.map(r => r.version!.number))
      const latest = retries.filter(r => r.version!.number === last && !focus.has(r))
      const changed = latest.filter(r => r.trial.outcome.status !== before.trial.outcome.status)
      const original = comparePayout && sale(before.trial)
      const after = changed.find(r => r.afterTrade === before.afterTrade) ?? changed[0] ?? latest.find(r => {
        const retry = sale(r.trial)
        return original && retry && retry.sold === original.sold && retry.paid !== original.paid
      })
      if (!after) continue
      pairs.push({ before, after, why })
      focus.add(before)
      focus.add(after)
      return
    }
  }
  const low = lowerRates(rows)
  pick(r => low.get(r), true)
  pick(r => {
    if (!r.delay || r.trial.input.kind !== 'call' || r.trial.outcome.status !== 'accepted') return
    return 'Accepted after ' + (r.delay % 3600 === 0 ? count(r.delay / 3600, 'hour') : count(r.delay, 'second'))
  })
  pick(r => {
    if (low.has(r) || !missed(r.trial)) return
    return r.trial.expect === 'refused' ? 'The agent expected a refusal' : 'The agent expected acceptance'
  })
  return { pairs, focus }
}

function verdict({ index, trial }: Row) {
  const wrong = missed(trial)
  const judgment = trial.expect ? `<span>Agent’s verdict</span><b class="${wrong ? 'bad' : ''}">${wrong ? 'Unexpected' : 'Expected'}</b>` : ''
  return `<div class="judgment">${judgment}</div><div class="comparison" data-index="${index}"></div>`
}

function heading(v?: Version) {
  return v ? `<header><span class="tag">Version ${v.number}</span><h2>${esc(v.title)}</h2></header>`
    : '<header><h2>Other trials</h2></header>'
}

function cards(pairs: Pair[]) {
  const left = new Set(pairs.map(p => p.before.version))
  const right = new Set(pairs.map(p => p.after.version))
  function half(r: Row, mixed: boolean, why = '') {
    const { trial, index, call } = r
    const trade = sale(trial)
    const refused = trial.outcome.status === 'refused'
    const outcome = trade ? payout(trade.paid) : refused ? 'Refused' : 'Accepted'
    const detail = refused ? result(trial.outcome) : ''
    return `<li id="trial-${index}">
      <h3><span class="tag">${mixed ? 'V' + r.version!.number + ' · ' : ''}Step ${index + 1}</span>${trial.reason ? 'Agent · ' + esc(trial.reason) : ''}</h3>
      <div><strong class="wide" title="${esc(saved(trial))}">${outcome}</strong>
        ${why ? `<p class="bad">${esc(why)}</p>` : ''}${detail ? `<p>${esc(detail)}</p>` : ''}</div>
      <p>${esc(call)}</p>
      <footer>${verdict(r)}</footer>
    </li>`
  }
  return `<section class="version comparisons"><div class="heads">
    <div>${[...left].map(heading).join('')}</div><div>${[...right].map(heading).join('')}</div>
  </div>${pairs.map(p => `<ol class="pair paper">${half(p.before, left.size > 1, p.why)}${half(p.after, right.size > 1)}</ol>`).join('')}</section>`
}

function row(r: Row) {
  const { index, trial, between, call } = r
  const title = trial.reason ? 'Agent · ' + trial.reason : call
  const wrong = missed(trial) ? 'bad' : ''
  return (between ? `<li class="quiet">${esc(between)}</li>` : '') + `<li id="trial-${index}">
    <span class="num wide">${String(index + 1).padStart(2, '0')}</span>
    <div class="attempt"><h3>${esc(title)}</h3>${trial.reason ? `<p>${esc(call)}</p>` : ''}</div>
    <div class="saved-result"><b>${trial.outcome.status === 'accepted' ? 'Accepted' : 'Refused'}</b><p class="${wrong}">${esc(saved(trial))}</p></div>
    ${verdict(r)}
  </li>`
}

function groups(rows: Row[]) {
  const byVersion = new Map<Version | undefined, Row[]>()
  for (const r of rows) {
    if (!byVersion.has(r.version)) byVersion.set(r.version, [])
    byVersion.get(r.version)!.push(r)
  }
  return [...byVersion].map(([v, group]) => `<section class="version">${heading(v)}<ol class="paper">${group.map(row).join('')}</ol></section>`).join('')
}

export function trials(steps: Trial[], files: Map<string, Version>, contract?: string) {
  const deployments = new Map<string, { version: Version, setup: string }>()
  const total = new Set(files.values()).size
  const actions: string[] = []
  const rows: Row[] = [], history: string[] = []
  let reads = 0, delay = 0, between: string[] = []
  steps.forEach((trial, index) => {
    const { input, outcome } = trial
    const deployment = input.kind === 'call' ? deployments.get(input.contract) : undefined
    const version = input.kind === 'deploy' ? files.get(input.wasm) : deployment?.version
    const call = action(trial, version)
    actions.push(call)
    const accepted = outcome.status === 'accepted'
    if (input.kind === 'undo') {
      between.push('Undo ' + (history.pop() ?? '(no change)'))
    } else if (input.kind === 'reset') {
      history.length = 0
      between.push('Reset copy')
    } else if (input.kind === 'advance' || input.kind === 'setBalance') {
      between.push(call)
      if (accepted) history.push('step ' + (index + 1))
    } else if (input.kind === 'call' || input.kind === 'deploy') {
      if (input.kind === 'deploy' && accepted && version && typeof outcome.value === 'string') {
        deployments.set(outcome.value, { version, setup: JSON.stringify(input.args) })
      }
      if (accepted) history.push(input.kind === 'deploy' && version ? 'version ' + version.number : 'step ' + (index + 1))
      if (reads) between.unshift(count(reads, 'read'))
      const previous = steps[index - 1]
      const afterTrade = previous?.input.kind === 'call' && previous.outcome.status === 'accepted'
      rows.push({ index, call, trial, version, setup: deployment?.setup, between: between.join(' · '), delay, afterTrade })
      between = []
      reads = 0
    } else {
      reads++
      return
    }
    delay = accepted && input.kind === 'advance' ? delay + input.seconds : 0
  })
  const trailing = [...between, ...(reads ? [count(reads, 'read')] : [])].join(' · ')
  const { pairs, focus } = comparisons(rows, total)
  const main = pairs.length ? cards(pairs) : groups(rows)
  const rest = focus.size ? rows.filter(r => !focus.has(r)) : []
  const more = rest.length ? groups(rest) : ''
  const folded = rest.length ? count(rest.length, 'more trial') + ' · ' : ''
  const raw = steps.map((s, i) => `<details id="step-${i}" class="raw-step">
    <summary>${i + 1}. ${esc(actions[i])} · ${s.outcome.status}<span class="comparison" data-index="${i}"></span></summary>
    <b>Agent’s saved step</b><pre>${esc(JSON.stringify(s, null, 2))}</pre></details>`).join('')
  return {
    actions,
    last: contract ? deployments.get(contract)?.version.number : undefined,
    count: count(total, 'version') + ' · ' + count(rows.length, 'trial'),
    html: `<div id="trials">${main}${trailing ? `<p class="fine">${esc(trailing)}</p>` : ''}<details id="all"><summary>${folded}All ${count(steps.length, 'step')}</summary>
      ${more}<h2>Step by step</h2>${raw}</details></div>`
  }
}
