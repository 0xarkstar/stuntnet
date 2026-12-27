import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { holders, usdc, xlm } from '../../core/known.ts'
import { expect, it } from 'vitest'
import type { Trial } from '@stuntnet/core'
import { versions } from '../src/versions.ts'
import { trials as render } from '../src/trials.ts'

const trials = (steps: Trial[], contract?: string) => render(steps, versions(steps), contract)

const deploy = (id: string, pair: string): Trial => ({
  input: { kind: 'deploy', as: 'seller', wasm: btoa(id), salt: '', args: [pair] },
  outcome: { status: 'accepted', value: id }, label: id + '.wasm'
})
const call = (contract: string, status: 'accepted' | 'refused'): Trial => ({
  input: { kind: 'call', contract, as: 'seller', fn: 'trade', args: ['123'] },
  outcome: { status }, expect: 'refused'
})

it('leads with missed expectations and the retry on the same pair, keeping intervening controls', () => {
  const steps: Trial[] = [
    deploy('original', 'a'), call('original', 'accepted'),
    { input: { kind: 'reset' }, outcome: { status: 'accepted' } },
    deploy('other', 'b'), call('other', 'refused'),
    deploy('fix', 'a'), call('fix', 'refused')
  ]
  const { last, html } = trials(steps, 'fix')
  const [lead, all] = html.split('<details id="all">')
  expect(last).toBe(3)
  expect(lead).toContain('original.wasm')
  expect(lead).toContain('Unexpected')
  expect(lead).toContain('The agent expected a refusal')
  expect(all).toContain('<li class="quiet">Reset copy</li>')
  expect(lead).toContain('fix.wasm')
  expect(lead).not.toContain('other.wasm')
  expect(all).toContain('other.wasm')
  expect(all).toContain('All 7 steps')
})

it('leaves the verdict empty without an expectation and folds an undo past a refusal', () => {
  const { html } = trials([deploy('v1', 'a'), { ...call('v1', 'refused'), expect: undefined },
    { input: { kind: 'undo' }, outcome: { status: 'accepted' } }, deploy('v2', 'a')])
  expect(html).not.toContain('Expected')
  expect(html).not.toContain('Unexpected')
  expect(html).toContain('Undo version 1')
})

it('keeps a refused deployment separate from the previous version after reset', () => {
  const { html, count } = trials([deploy('original', 'a'), { input: { kind: 'reset' }, outcome: { status: 'accepted' } },
    { ...deploy('fix', 'b'), expect: 'accepted', outcome: { status: 'refused' } }])
  const [lead] = html.split('<details id="all">')
  expect(count).toContain('1 version')
  expect(lead).toContain('original.wasm')
  const [original, other] = lead.split('<h2>Other trials</h2>')
  expect(original).not.toContain('fix.wasm')
  expect(other).toContain('fix.wasm')
  expect(lead).not.toContain('class="pair ')
})

it('keeps redeployments in one version and matches calls by constructor values', () => {
  const again = { ...deploy('again', 'b'), input: deploy('original', 'b').input }
  const steps = [deploy('original', 'a'), again, call('again', 'accepted'),
    deploy('fix', 'a'), { ...call('fix', 'refused'), reason: 'Wrong pair' },
    { ...deploy('retry', 'b'), input: deploy('fix', 'b').input }, { ...call('retry', 'refused'), reason: 'Same pair' }]
  const { last, count, html } = trials(steps, 'retry')
  expect(count).toBe('2 versions · 7 trials')
  expect(last).toBe(2)
  const [lead] = html.split('<details id="all">')
  expect(lead).toContain('Same pair')
  expect(lead).not.toContain('Wrong pair')
})

it('uses deployed signatures without an inspection and keeps the reason out of the version title', () => {
  const wasm = readFileSync(new URL('../../core/test/add.wasm', import.meta.url)).toString('base64')
  const { html } = trials([{
    input: { kind: 'deploy', args: [], as: 'seller', wasm, salt: '' },
    outcome: { status: 'accepted', value: 'id' }, reason: 'Load contract'
  }, {
    input: { kind: 'call', contract: 'id', fn: 'add', args: [1000, 2], as: 'seller' },
    outcome: { status: 'accepted', value: 1002 }
  }])
  expect(html).toContain('<h2>add(a, b)</h2>')
  expect(html).toContain('<h3>add · a 1,000 · b 2</h3>')
})

it('leads with the attributed reason and formats the call without inferring units', () => {
  const { html } = trials([{
    input: { kind: 'call', contract: 'v1', as: 'seller', fn: 'sell',
      args: { seller: holders[1], amount: '10000000000', min_xlm: '80000000000', deadline: '2000000000' } },
    reason: 'Check <floor>', outcome: { status: 'refused' }
  }])
  expect(html).toContain('<h3>Agent · Check &#60;floor&#62;</h3>')
  expect(html).toContain('sell · seller GBYE…XO6S · amount 10,000,000,000 · min_xlm 80,000,000,000 · deadline 2,000,000,000 (2033-05-18 03:33:20 UTC)')
  expect(html).not.toContain(' USDC')
})

it('pairs a poor per-unit payout with its refusal before unrelated misses', () => {
  const sale = (contract: string, sold: string, paid?: string): Trial => ({
    input: { kind: 'call', contract, as: 'seller', fn: 'sell', args: { amount: sold } },
    expect: paid ? 'accepted' : 'refused',
    outcome: paid ? { status: 'accepted', value: paid, changes: [
      { address: 'seller', asset: usdc, before: sold, after: '0', delta: '-' + sold },
      { address: 'seller', asset: xlm, before: '0', after: paid, delta: paid }
    ] } : { status: 'refused' }
  })
  const steps = [deploy('old', 'a'), sale('old', '10000000', '86505028'),
    sale('old', '10000000000', '45792389972'), call('old', 'accepted'),
    deploy('new', 'a'), call('new', 'refused'), sale('new', '10000000000')]
  const [lead, more] = trials(steps).html.split('<details id="all">')
  expect([...lead.matchAll(/id="trial-(\d+)"/g)].map(m => m[1])).toEqual(['2', '6', '3', '5'])
  expect(lead.split('id="trial-3"')[0]).not.toContain('Unexpected')
  expect(lead).toContain('1,000 USDC → 4,579.2389972 XLM')
  expect(lead).toContain('4,579.24 XLM')
  expect(lead).toContain('47% less per USDC than the 1 USDC sale (step 2)')
  expect(more).toContain('3 more trials')
  expect(more).toContain('id="trial-1"')

  // An improved payout is visible even when both contracts accept the sale.
  const original = [steps[0], steps[1], steps[2], steps[4]]
  const retry = (paid: string) => trials([...original, sale('new', '10000000000', paid)]).html.split('<details id="all">')[0]
  expect(retry('45792389972')).not.toContain('class="pair ')
  const improved = retry('82000000000')
  expect(improved).toContain('class="pair ')
  expect(improved).toContain('8,200 XLM')
})

it('pairs the three changes with the final file even without any agent prose', () => {
  const saved = readFileSync(new URL('../src/saved.stuntnet', import.meta.url), 'utf8')
  const steps: Trial[] = JSON.parse(gunzipSync(Buffer.from(saved, 'base64url')).toString()).report.steps
  const { html } = trials(steps.map(({ input, outcome, expect }) => ({ input, outcome, expect })))
  const [lead, all] = html.split('<details id="all">')
  expect([...lead.matchAll(/id="trial-(\d+)"/g)].map(m => Number(m[1]) + 1)).toEqual([12, 52, 15, 62, 18, 64])
  expect(lead.match(/Version \d/g)).toEqual(['Version 1', 'Version 3'])
  expect(lead).toContain('47% less per USDC than the 1 USDC sale (step 10)')
  expect(lead).toContain('Expired')
  expect(lead).toContain('The agent expected a refusal')
  expect(all).toContain('32 more trials · All 64 steps')
  expect(all.match(/Version \d/g)).toEqual(['Version 1', 'Version 2', 'Version 3'])
  expect(all).toContain('id="trial-21"')
  expect(all).toContain('id="trial-44"')
})

it('matches clock moves across reads, ignoring ordinary refusals and different delays', () => {
  const wait = (seconds: number): Trial => ({ input: { kind: 'advance', seconds }, outcome: { status: 'accepted' } })
  const steps: Trial[] = [deploy('old', 'a'), wait(123), { ...call('old', 'accepted'), expect: 'accepted' },
    deploy('new', 'a'), call('new', 'refused'), wait(1), call('new', 'refused'),
    wait(123), { input: { kind: 'catalog' }, outcome: { status: 'accepted' } }, call('new', 'refused')]
  const [lead] = trials(steps).html.split('<details id="all">')
  expect([...lead.matchAll(/id="trial-(\d+)"/g)].map(m => m[1])).toEqual(['2', '9'])
  expect(lead).toContain('123 seconds')
})

it('lists every trial for one file or unchanged outcomes, even with a missed expectation', () => {
  const old = [deploy('old', 'a'), call('old', 'accepted')]
  for (const steps of [old, [...old, deploy('new', 'a'), { ...call('new', 'accepted'), expect: 'accepted' as const }]]) {
    const [lead, all] = trials(steps).html.split('<details id="all">')
    expect(lead.match(/id="trial-/g)).toHaveLength(steps.length)
    expect(lead).not.toContain('class="pair ')
    expect(all).not.toContain('more trial')
  }
})

it('matches a repeat on changed state to the retry after a successful trade', () => {
  const steps = [deploy('old', 'a'), { ...call('old', 'accepted'), expect: undefined }, call('old', 'accepted'),
    deploy('new', 'a'), call('new', 'refused'), call('new', 'refused'),
    { ...call('new', 'accepted'), expect: undefined }, call('new', 'refused')]
  const [lead] = trials(steps).html.split('<details id="all">')
  expect(lead).toContain('id="trial-7"')
  expect(lead).not.toContain('id="trial-5"')
})
