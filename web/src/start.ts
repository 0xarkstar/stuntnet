import type { Ledger, TrialLog } from '@stuntnet/core'
import { pool, usdc, xlm } from '../../core/known.ts'
import { escapeHtml, rate } from '../../shared/format.ts'
import type { Version } from './versions.ts'
import { payout } from './trials.ts'
import { arrow, machine } from './art.ts'

const url = 'https://0xarkstar.github.io/stuntnet/mcp.tgz'
const commands = [
  'claude mcp add --transport stdio stuntnet -- npx -y ' + url,
  'codex mcp add stuntnet -- npx -y ' + url,
  JSON.stringify({ mcpServers: { stuntnet: { command: 'npx', args: ['-y', url] } } })
]
const terminal = 'Run this in your project folder.'
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
const amount = (n: bigint) => rate(n).replace(/\.00$/, '')
const panel = (tag: string, title: string, detail: string, bad = false) =>
  `<section><div class="tag">${tag} ${arrow}</div><strong class="wide${bad ? ' bad' : ''}">${title}</strong><p>${detail}</p></section>`

function highlights({ steps }: TrialLog, files: Map<string, Version>) {
  const versions = new Map<string, number>()
  const calls = steps.flatMap(({ input, outcome, reason }) => {
    if (input.kind === 'deploy' && outcome.status === 'accepted' && typeof outcome.value === 'string') {
      versions.set(outcome.value, files.get(input.wasm)!.number)
    }
    if (input.kind !== 'call') return []
    const change = (asset: string) => BigInt(outcome.changes?.find(c => c.address === pool && c.asset === asset)?.delta ?? 0)
    return [{ input, reason, version: versions.get(input.contract) ?? 0, status: outcome.status,
      sold: change(usdc), paid: -change(xlm) }]
  })
  const sales = calls.filter(c => c.status === 'accepted' && c.sold > 0n && c.paid > 0n)
    .sort((a, b) => Number(b.sold - a.sold))
  const sale = sales[0]
  const refused = steps.filter(s => s.outcome.status === 'refused').length
  const outcomes = panel('Results', count(refused, 'refusal'), 'Review the saved outcomes.')
  if (!sale) {
    return panel('Agent', count(new Set(versions.values()).size, 'version'), 'Deployed on the copy.')
      + panel('On the copy', count(calls.length, 'call'), 'Tried by the agent.') + outcomes
  }

  // Repeating a small sale after a large one can give a worse rate on the changed pool.
  const smaller = sales.filter(c => c.input.contract === sale.input.contract && c.sold < sale.sold)
    .sort((a, b) => Number(a.sold - b.sold))[0]
  let difference = ''
  if (smaller) {
    const baseline = smaller.paid * sale.sold
    const drop = (baseline - sale.paid * smaller.sold) * 100n
    const percent = (drop + baseline / 2n) / baseline
    if (percent > 0n) difference = `<b>${percent}% less</b> per USDC than selling ${amount(smaller.sold)} USDC.`
  }
  const matches = (v: unknown) => v === String(sale.sold) || v === Number(sale.sold)
  const field = Object.entries(sale.input.args).find(([, value]) => matches(value))?.[0]
  const retry = calls.findLast(c => c.version > sale.version && c.input.fn === sale.input.fn &&
    c.input.as === sale.input.as && c.status === 'refused' &&
    Object.entries(c.input.args).some(([key, value]) => key === field && matches(value)))
  const version = (n: number) => n ? 'Agent · Version ' + n : 'Agent'
  return panel(version(sale.version), amount(sale.sold) + ' USDC', 'The agent sold it for XLM on Soroswap.')
    + panel('Pool on the copy', payout(sale.paid), difference || 'Paid to the seller.', !!difference)
    + (retry ? panel(version(retry.version), 'Sale refused', retry.reason && retry.reason.length <= 80
      ? '“' + escapeHtml(retry.reason) + '”' : 'The agent retried the same amount.') : outcomes)
}

export function start(log: TrialLog, initial: Ledger, files: Map<string, Version>) {
  const date = new Date(initial.time * 1000).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })
  return `<div class="agent-start"><main>
    <section class="poster">
      <div class="intro">
        <h1 tabindex="-1">Let your AI agent<br>break it here.</h1>
        <p class="lead">Your agent tests your contract on a private copy of Stellar mainnet, fixes what breaks and sends you a link. Replay every trial in your browser.</p>
        <div class="choices">
          <div class="actions">
            <a class="go" href="#saved">See what an agent found ${arrow}</a>
            <a class="second" href="#connect">Connect your agent ↓</a>
          </div>
          <p class="fine">No agent or wallet needed. Nothing to install.</p>
        </div>
      </div>
      ${machine()}
    </section>
    <div class="ticket paper" role="group" aria-label="Saved run">
      ${highlights(log, files)}
      <section><div class="tag">Saved run</div><a href="#saved" class="wide">${count(log.steps.length, 'step')} ↗</a><p>Replay the run from ${date}.</p></section>
    </div>
    <section id="connect">
      <h2>Connect <br>your agent.</h2>
      <div>
        <div role="group" aria-label="Choose an agent" class="switch">
          <button aria-pressed="true">Claude Code</button><button aria-pressed="false">Codex</button><button aria-pressed="false">Cursor</button>
        </div>
        <p id="hint">${terminal}</p>
        <div class="command"><code id="command">${commands[0]}</code><button id="copy" aria-live="polite">Copy</button></div>
        <p class="say"><b>Then ask</b> “Try this contract against the real Soroswap pool on a Stuntnet copy, fix any problems you find, and give me a link to review the trials.”</p>
      </div>
    </section>
  </main>
  <footer>
    <div><a class="second" href="#swap">Replay the August swap ↗</a><p>On 25 August 2026, a Stellar pool swapped USDC for USDC and lost <b>717,518 USDC.</b></p></div>
    <div><a class="second" href="#workbench">Drop a contract in the workbench ↗</a><p>Try a .wasm file by hand on a private copy.</p></div>
  </footer></div>`
}

export function connectStart(app: HTMLElement) {
  app.addEventListener('click', async e => {
    const button = (e.target as Element).closest('.agent-start button')
    if (!button) return
    const line = app.querySelector('#command')!
    const copy = app.querySelector('#copy')!
    if (button !== copy) {
      const tabs = [...app.querySelectorAll('.switch button')]
      tabs.forEach(tab => tab.setAttribute('aria-pressed', String(tab === button)))
      const index = tabs.indexOf(button)
      app.querySelector('#hint')!.textContent = index === 2
        ? 'Add this to a new .cursor/mcp.json or merge it with your existing settings.' : terminal
      line.textContent = commands[index]
      copy.textContent = 'Copy'
      return
    }
    const command = line.textContent!
    try {
      await navigator.clipboard.writeText(command)
      if (command === line.textContent) copy.textContent = 'Copied'
    } catch {
      if (line.isConnected && command === line.textContent) {
        getSelection()?.selectAllChildren(line)
        copy.textContent = 'Copy the selected text'
      }
    }
  })
}
