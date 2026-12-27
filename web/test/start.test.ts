import type { Ledger, Trial } from '@stuntnet/core'
import { expect, it } from 'vitest'
import { pool, usdc, xlm } from '../../core/known.ts'
import { versions } from '../src/versions.ts'
import { start } from '../src/start.ts'

const initial: Ledger = { time: 0, network: '', seq: 3, protocol: 30, reserve: 0, max: 1, persistent: 1, temp: 1 }
const render = (steps: Trial[]) => start({ title: 'Run', finding: 'Result', steps }, initial, versions(steps))
const deploy = (value: string): Trial => ({
  input: { kind: 'deploy', as: 'seller', wasm: btoa(value), salt: '', args: [usdc, xlm] },
  outcome: { status: 'accepted', value }
})
function sale(contract: string, amount: string, paid?: string, extra = {}): Trial {
  const input = { kind: 'call' as const, fn: 'swap', as: 'seller', contract, args: { amount, ...extra } }
  if (!paid) return { input, outcome: { status: 'refused' }, reason: '<img src=x>' }
  const change = (asset: string, delta: string) => ({ address: pool, asset, before: '0', after: delta, delta })
  return { input, outcome: { status: 'accepted', changes: [change(usdc, amount), change(xlm, '-' + paid)] } }
}

it('compares the large sale with a smaller sale and finds its retry across deployments', () => {
  const mismatch = sale('other', '20000000', undefined, { minimum: '200000000' })
  const html = render([
    deploy('old'), sale('old', '200000000', '500000000'), sale('old', '20000000', '100000000'),
    sale('old', '20000000', '10000000'), deploy('other'), mismatch,
    deploy('new'), sale('new', '200000000')
  ])
  for (const text of ['20 USDC', '50 XLM', '50% less', 'Version 3', 'Sale refused', '8 steps', '1 Jan 1970']) {
    expect(html).toContain(text)
  }
  expect(html).not.toContain('<img')
})

it('summarizes a run without matching trades without claiming a price or a refusal', () => {
  const html = render([deploy('new')])
  expect(html).toContain('1 step')
  expect(html).not.toContain('Sale refused')
  expect(html).not.toContain('% less')
})

it('shows the same rounded payout and final retry as the report', () => {
  const html = render([deploy('old'), sale('old', '10000000000', '45792389972'),
    deploy('middle'), sale('middle', '10000000000'), deploy('last'), sale('last', '10000000000')])
  expect(html).toContain('4,579.24 XLM')
  expect(html).toContain('Version 3')
})

it('gives the same request on the start page as in the agent guide', () => {
  expect(render([])).toContain('Try this contract against the real Soroswap pool on a Stuntnet copy, fix any problems you find, and give me a link to review the trials.')
})

it('numbers files across resets and new addresses in the start strip', () => {
  const html = render([deploy('first'), { input: { kind: 'reset' }, outcome: { status: 'accepted' } },
    { ...deploy('second'), input: deploy('first').input }, sale('second', '200000000', '500000000'),
    deploy('fix'), sale('fix', '200000000')])
  expect(html).toContain('Version 1')
  expect(html).toContain('Version 2')
  expect(html).not.toContain('Version 3')
})
