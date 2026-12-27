import type { Comparison } from '@stuntnet/core'
import { clock, escapeHtml as esc, ledger } from '../../shared/format.ts'
import { unreachable } from '../../shared/common.ts'
import { arrow, machine } from './art.ts'
import { run } from './client.ts'
import { count, result, trials } from './trials.ts'
import './report.css'

export type Preview = NonNullable<Awaited<ReturnType<typeof run<'previewWorld'>>>>

function summary(finding: string) {
  const sentences = new Intl.Segmenter('en', { granularity: 'sentence' }).segment(finding)
  const rest = finding.length > 350 ? [...sentences][2]?.index : undefined
  const lead = `<p class="lead">${esc(finding.slice(0, rest))}</p>`
  if (!rest) return lead
  return lead + `<details><summary>Read all of it</summary><p class="lead">${esc(finding.slice(rest))}</p></details>`
}

function next(last?: number) {
  return `<div class="next" id="next">
    <section class="continue">
      <div><div class="tag">Same private copy</div><h2>Try another call.</h2>
        <p>Change the inputs and try the contract by hand.</p>
        <button class="go" id="continue">Continue in workbench ${arrow}</button>
      </div>${machine()}
    </section>
    ${last ? `<section class="practice">
      <div class="tag">Stellar testnet</div><h2>Try it on testnet.</h2>
      <p>Review the file and constructor values before you deploy. Mainnet stays untouched.</p>
      <button class="go" id="deploy-version">Deploy version ${last} to testnet ${arrow}</button>
    </section>` : ''}
  </div>`
}

export function showReport(app: HTMLElement, preview: Preview, encoded: string | undefined, resume: (testnet: boolean) => void) {
  const { report: { title, finding, steps, untested }, initial, ledgers, contract } = preview
  const date = new Date(initial.time * 1000).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })
  const list = trials(steps, preview.files, contract)
  const n = steps.length
  const root = document.createElement('main')
  root.className = 'agent-report'
  root.innerHTML = `<div class="summary">
    <div>
      <strong class="tag author">Written by the agent</strong>
      <h1 tabindex="-1"${/[.!?。！？]["”’)]?$/.test(title) ? '' : ' class="compact"'}>“${esc(title)}”</h1>
      ${summary(finding)}
    </div>
    <section class="replay paper" aria-label="Replay saved trials">
      <div class="between tag">Your replay <span>Saved run · ${date}</span></div>
      <div role="status" aria-atomic="true"><h2 id="status"></h2><p id="details"></p></div>
      <div class="track${n > 60 ? ' dense' : ''}" aria-hidden="true">${'<i></i>'.repeat(n)}</div>
      <button class="go" id="replay">Run all of it again ${arrow}</button>
    </section>
  </div>
  <div class="request"><span class="tag">Mainnet copy</span>
    <strong>Ledger ${ledger(initial.seq)} · ${clock(initial.time * 1000)}</strong>
    ${ledgers.length > 1 ? 'Entries from ' + count(ledgers.length, 'ledger') : ''}
    <span class="count">${list.count} · ${count(n, 'step')}</span></div>
  ${list.html}
  <p class="limit">${untested ? `<b>Untested, according to the agent</b> · ${esc(untested)}<br>` : ''}
    A clean run is no substitute for an audit. Matching results do not authenticate a shared copy.</p>
  ${next(list.last)}`
  app.append(root)
  app.querySelector<HTMLAnchorElement>('a[href="#next"]')!.onclick = e => {
    e.preventDefault()
    root.querySelector('#next')!.scrollIntoView()
  }
  const button = root.querySelector<HTMLButtonElement>('#replay')!
  const status = root.querySelector('#status')!
  const details = root.querySelector('#details')!
  const track = root.querySelector('.track')!.children
  const cells = steps.map(() => [] as HTMLElement[])
  for (const cell of root.querySelectorAll<HTMLElement>('.comparison')) cells[Number(cell.dataset.index)].push(cell)

  function display(label: string, text: string, bad = false) {
    status.textContent = label
    status.classList.toggle('bad', bad)
    details.textContent = text
  }
  function mark(i: number, state: string, answer: string) {
    track[i].className = state
    for (const cell of cells[i]) {
      cell.innerHTML = '<span>Your replay</span>' + answer
      const row = cell.closest('li')
      if (row) row.className = state
    }
  }
  function progress(i: number) {
    display(`Step ${i + 1} of ${n}`, list.actions[i])
    mark(i, 'current', '<b>Running…</b>')
  }
  display('Not run here yet', `Replay all ${count(n, 'step')} in this tab on a private copy of Stellar mainnet.`)
  steps.forEach((_, i) => mark(i, '', '<b>Not run</b>'))
  button.disabled = !n
  button.onclick = async () => {
    button.disabled = true
    button.textContent = 'Running in this tab…'
    for (const previous of root.querySelectorAll('.actual')) previous.remove()
    steps.forEach((_, i) => mark(i, '', '<b>Waiting</b>'))
    let done = 0
    const changes: number[] = []
    progress(0)
    try {
      await run('repeat', encoded, message => {
        if (!root.isConnected) return
        const { same, why, actual } = JSON.parse(message) as Comparison
        const i = done++
        if (same) mark(i, 'match', '<b>Same</b>')
        else {
          changes.push(i)
          const saved = steps[i].outcome
          const here = actual ? actual.status + ' ' + result(actual) : why
          mark(i, 'different', `<b class="bad">Different</b><small>${esc(why)}<br>${esc(here)} here<br>${saved.status} ${esc(result(saved))} saved</small>`)
          const data = document.createElement('pre')
          data.className = 'actual'
          data.textContent = 'Your replay · ' + why + '\n' + (actual ? JSON.stringify(actual, null, 2) : '')
          root.querySelector('#step-' + i)!.append(data)
        }
        if (done < n) progress(done)
      })
      button.innerHTML = 'Run all of it again ' + arrow
      if (!changes.length) display(`All ${n} match`, 'Your replay gave the same results as the saved run.')
      else {
        const i = changes[0]
        display(count(changes.length, 'result') + ' changed', list.actions[i] + ' · ', true)
        const link = document.createElement('button')
        link.textContent = 'See step ' + (i + 1)
        link.onclick = () => {
          root.querySelector<HTMLDetailsElement>('#all')!.open = true
          const step = root.querySelector<HTMLDetailsElement>('#step-' + i)!
          step.open = true
          step.scrollIntoView()
        }
        details.append(link)
      }
    } catch (e) {
      steps.forEach((_, i) => mark(i, '', '<b>Not run</b>'))
      display(unreachable(e) ? 'Server unreachable' : 'Replay unavailable',
        'Couldn’t load the copy for replay. You can still read the saved results.', true)
      button.innerHTML = 'Try again ' + arrow
    } finally {
      button.disabled = false
    }
  }
  root.querySelector<HTMLButtonElement>('#continue')!.onclick = () => resume(false)
  const deploy = root.querySelector<HTMLButtonElement>('#deploy-version')
  if (deploy) deploy.onclick = () => resume(true)
}
