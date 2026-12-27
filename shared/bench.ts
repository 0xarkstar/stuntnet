import { contract as sdk, Contract, hash, scValToNative, xdr } from '@stellar/stellar-sdk'
import { createSession, DeploymentError, importWorld, known, soroswap, usdc, xlm, type CallResult, type HistoryItem, type Session } from '@stuntnet/core'
import type { FetchState } from '../core/state.ts'
import { describe, loadSpec } from '../core/spec.ts'
import { explain, type Failure, type Problem } from './errors.ts'
import { amount, short } from './format.ts'
import { fields, show, toArgs, type Field } from './spec.ts'
import { balanceKeys, codeKey, instance, pool, sampleKeys } from './hints.ts'
import { holders, unit, unreachable } from './common.ts'

export interface Fn { name: string, doc: string, outputs: string[], fields: Field[] }
/** `token` is set when the contract itself says what its amounts mean. */
export interface Loaded { address: string, name: string, fns: Fn[], own: boolean, token?: Token }
export interface Token { symbol: string, decimals: number }
export interface Row { asset: string, address: string, who: string, symbol: string, decimals: number, before: string, after: string }
export interface Step { title: string, text: string, rows?: Row[] }
export interface Outcome {
  value?: string, hint?: string, scaled?: string, problem?: Problem, rows: Row[]
  events: { from: string, topics: string, data: string }[]
  text: string, reads: number, ms: number
}

const asset = 'asset' as const
type AnySpec = sdk.Spec | typeof asset

/** What `value` means for an asset with this many decimals. */
export function decimal(value: bigint, decimals: number) {
  const sign = value < 0n ? '-' : '', v = value < 0n ? -value : value
  const scaled = decimals > 7 ? v / 10n ** BigInt(decimals - 7) : v * 10n ** BigInt(7 - decimals)
  return sign + amount(scaled, scaled % 100_000n && scaled < unit ? 7 : 2)
}

export function functions(spec: sdk.Spec): Fn[] {
  return describe(spec).map(({ name, inputs, outputs }) => ({
    name, outputs, doc: spec.getFunc(name).doc.toString(), fields: fields(spec, name, inputs.map(i => i.type))
  }))
}

/** One private copy of mainnet with the contracts a visitor works on. */
export class Bench {
  private specs = new Map<string, Promise<AnySpec>>()
  private raw = new Map<string, sdk.Spec>()
  private tokens = new Map<string, Promise<Token>>()
  private names = new Map<string, string>(known.map(k => [k.address, k.name]))
    .set(pool, 'Soroswap pool')
  private own = new Map<string, Uint8Array>()
  constructor(readonly session: Session) {}

  static async open(world?: string, shared?: FetchState) {
    return new Bench(await (world !== undefined ? importWorld(world, { network: 'mainnet' }, shared) : createSession()))
  }
  get info() { return { ledger: this.session.ledger, time: this.session.closeTime * 1000 } }

  name(address: string, caller?: string) {
    if (address === caller) return 'Caller'
    return this.names.get(address) ?? (address.startsWith('C') ? 'Contract ' : 'Account ') + short(address)
  }
  private spec(id: string) {
    let found = this.specs.get(id)
    if (!found) {
      const get = (keys: string[]) => this.session.getEntries(keys)
      found = loadSpec(id, get).then(async s => {
        this.raw.set(id, s)
        const names = new Set(s.funcs().map(f => f.name.toString()))
        return names.has('set_authorized') && names.has('clawback') && !this.own.has(id) ? asset : s
      })
      found.catch(() => this.specs.delete(id))
      this.specs.set(id, found)
    }
    return found
  }
  private explain(failure: Failure, called?: string) {
    return explain(failure, called, id => this.spec(id), id => this.name(id))
  }

  async load(address: string): Promise<Loaded> {
    try {
      await this.spec(address)
    } catch (e) {
      if (unreachable(e)) throw e
      const { title } = await this.explain({ error: (e as Error).message }, address)
      throw Error(title + (title.startsWith('There is no contract') ? ' on mainnet or in your copy' : ''))
    }
    const fns = functions(this.raw.get(address)!).filter(f => !f.name.startsWith('__'))
    const isToken = ['balance', 'decimals', 'symbol'].every(n => fns.some(f => f.name === n && f.outputs.length))
    const token = isToken ? await this.token(address) : undefined
    return { address, name: this.names.get(address) ?? short(address), fns, own: this.own.has(address), token: token?.decimals ? token : undefined }
  }

  async deploy(wasm: Uint8Array, as: string, typed: string[], name: string) {
    const spec = sdk.Spec.fromWasm(wasm)
    const constructorArgs = constructorValues(spec, typed)
    let address
    try {
      address = await this.session.deploy({ wasm, as, constructorArgs })
    } catch (e) {
      const failure = e instanceof DeploymentError ? e : undefined
      if (unreachable(e)) throw e
      const { title, detail } = await explain({ ...failure, error: (e as Error).message }, failure?.contract,
        id => id === failure?.contract ? Promise.resolve(spec) : this.spec(id), id => this.name(id))
      throw Error(detail ? `${title}. ${detail}` : title)
    }
    this.own.set(address, wasm)
    this.names.set(address, name)
    return this.load(address)
  }

  async token(id: string) {
    let found = this.tokens.get(id)
    if (!found) {
      const ask = async (fn: string) => (await this.session.preview({ contract: id, fn, args: [], as: holders[0] })).value
      found = (async () => {
        const [symbol, decimals] = [await ask('symbol'), await ask('decimals')]
        return {
          symbol: symbol === 'native' ? 'XLM' : typeof symbol === 'string' ? symbol : short(id),
          decimals: typeof decimals === 'number' ? decimals : 0
        }
      })()
      found.catch(() => this.tokens.delete(id))
      this.tokens.set(id, found)
    }
    return found
  }

  async run(id: string, fn: string, typed: string[], as: string): Promise<Outcome> {
    await this.spec(id)
    const spec = this.raw.get(id)!
    const form = functions(spec).find(f => f.name === fn)!
    const r = await this.session.call({ contract: id, fn, args: toArgs(spec, fn, form.fields, typed), as })
    return this.result(r, as, id, form)
  }

  async result(r: CallResult, as: string, id: string, form?: Fn): Promise<Outcome> {
    const out: Outcome = { rows: [], events: [], text: '', reads: r.reads, ms: Math.round(r.ms) }
    if (r.ok) {
      out.events = r.events.map(e => ({
        from: e.contract ? this.name(e.contract, as) : '', topics: e.topics.map(show).join(' '), data: show(e.data)
      }))
      await this.summarize(out, r, as, id, form)
    } else {
      out.problem = await this.explain(r, id)
      out.text = out.problem.title + '. Nothing changed.'
    }
    return out
  }

  private async summarize(out: Outcome, r: Pick<CallResult, 'changes'> & { value?: unknown }, as: string, id: string, fn?: Fn) {
    if ('value' in r) out.value = show(r.value)
    for (const c of r.changes) {
      const t = await this.token(c.asset)
      out.rows.push({
        asset: c.asset, address: c.address, who: this.name(c.address, as), ...t,
        before: decimal(c.before, t.decimals), after: decimal(c.after, t.decimals)
      })
    }
    const caller = r.changes.map((c, i) => ({ ...c, ...out.rows[i] })).filter(c => c.address === as)
    if (typeof r.value === 'bigint') {
      let matches = caller.filter(c => c.delta === r.value)
      if (!matches.length) matches = caller.filter(c => c.delta < 0n && -c.delta === r.value)
      if (matches.length === 1) {
        const { delta, decimals, symbol } = matches[0]
        out.hint = `${decimal(delta < 0n ? -delta : delta, decimals)} ${symbol} ${delta < 0n ? 'paid' : 'received'}`
      } else if (fn && /128/.test(fn.outputs[0]) && r.value) {
        const { token } = /balance|supply|allowance/.test(fn.name) ? await this.load(id) : {}
        if (token) out.hint = `${decimal(r.value, token.decimals)} ${token.symbol}`
        else out.scaled = decimal(r.value, 7)
      }
    }
    out.text = caller.length
      ? caller.map(c => `${c.delta < 0n ? 'Paid' : 'Got'} ${decimal(c.delta < 0n ? -c.delta : c.delta, c.decimals)} ${c.symbol}`).sort().reverse().join(', ').replace(', Got', ', got')
      : out.value === undefined ? 'Return value unavailable' : `Returned ${out.hint ?? out.value}`
  }

  undo() { this.session.undo(); this.forget() }
  reset() { this.session.reset(); this.forget() }
  /** Contracts deployed by an undone step no longer exist. */
  private forget() {
    const left = new Set(this.session.history.flatMap(h => h.kind === 'deploy' ? [h.contract] : []))
    for (const id of this.own.keys()) {
      if (left.has(id)) continue
      this.own.delete(id)
      this.specs.delete(id)
    }
  }

  /** What an opened copy already contains. Taken from its history, not from text in the link. */
  async story(preferDeployment = false) {
    const { history } = this.session
    for (const h of history) {
      if (h.kind !== 'deploy' || this.own.has(h.contract)) continue
      const wasm = await this.wasm(h.contract)
      if (wasm) this.own.set(h.contract, wasm)
      this.names.set(h.contract, 'Contract ' + short(h.contract))
    }
    const call = history.findLast(h => h.kind === 'call')
    const deploy = history.findLast(h => h.kind === 'deploy')
    const last = preferDeployment ? deploy ?? call : call ?? deploy
    const loaded = last && await this.load(last.contract)
    const steps: Step[] = []
    const balances = new Map<string, Row>()
    let outcome: Outcome | undefined
    for (const [i, h] of history.entries()) {
      if (h.kind !== 'call') {
        steps.push(this.step(h))
        continue
      }
      const saved = h.ret === undefined ? {} : { value: scValToNative(xdr.ScVal.fromXDR(h.ret, 'base64')) }
      const changes = this.session.balanceChangesAt(i)
      const fn = loaded?.address === h.contract ? loaded.fns.find(f => f.name === h.fn) : undefined
      outcome = { rows: [], events: [], text: '', reads: 0, ms: 0 }
      await this.summarize(outcome, { ...saved, changes }, h.as, h.contract, fn)
      const result = outcome.value === undefined || outcome.text.startsWith('Returned') ? outcome.text : outcome.text + ' · Returned ' + outcome.value
      steps.push({ title: h.fn, text: `${result} · ${this.name(h.contract)} by ${short(h.as)}`, rows: outcome.rows })
      for (const row of outcome.rows) {
        const key = row.asset + row.address
        const before = balances.get(key)?.before ?? row.before
        balances.set(key, { ...row, before, who: this.name(row.address, call?.as) })
      }
    }
    if (preferDeployment && last?.kind === 'deploy' && call?.contract !== last.contract) return { steps, loaded, rows: [...balances.values()], caller: last.as }
    return { steps, loaded, outcome, rows: [...balances.values()], caller: call?.as, fn: call?.fn }
  }
  private step(h: HistoryItem): Step {
    switch (h.kind) {
      case 'deploy': return { title: 'New contract ' + short(h.contract), text: 'Put on the copy by ' + short(h.as) }
      case 'override': return { title: 'Balance set by hand', text: short(h.address) }
      case 'advance': return { title: 'Clock moved', text: `${h.seconds} seconds ahead` }
      default: return { title: 'Transaction', text: '' }
    }
  }

  async wasm(id: string): Promise<Uint8Array | undefined> {
    const own = this.own.get(id)
    if (own) return own
    const read = async (key: xdr.LedgerKey) => {
      const k = key.toXDR('base64')
      const pair = (await this.session.getEntries([k]))[k]
      return pair && xdr.LedgerEntry.fromXDR(pair[0], 'base64').data
    }
    const data = await read(new Contract(id).getFootprint())
    if (data?.type !== 'contractData' || data.contractData.val.type !== 'scvContractInstance') return
    const exec = data.contractData.val.instance.executable
    if (exec.type !== 'contractExecutableWasm') return
    const code = await read(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: exec.wasmHash })))
    return code?.type === 'contractCode' ? code.contractCode.code : undefined
  }

  /** Show the same four balances before the sample runs and after undo. */
  async sampleRows(caller: string, pool: string) {
    const rows: Row[] = []
    for (const [address, who] of [[caller, 'Caller'], [pool, 'Soroswap pool']]) {
      for (const [asset, symbol] of [[xlm, 'XLM'], [usdc, 'USDC']]) {
        const balance = decimal(await this.session.balance(asset, address), 7)
        rows.push({ asset, address, who, symbol, decimals: 7, before: balance, after: balance })
      }
    }
    return rows
  }

  /** The sample: sell USDC for XLM, with a floor just below what 100 USDC gets now. */
  async sample(wasm: Uint8Array) {
    await this.session.getEntries([...sampleKeys(holders[0]), codeKey(hash(wasm))])
    const hundred = 100n * unit
    const quoted = await this.session.preview({
      as: holders[0], contract: soroswap, fn: 'router_get_amounts_out', args: [hundred, [usdc, xlm]]
    })
    if (!quoted.ok) throw Error((await this.explain(quoted)).title)
    const pair = await this.session.preview({ as: holders[0], contract: soroswap, fn: 'router_pair_for', args: [usdc, xlm] })
    if (typeof pair.value !== 'string') throw Error('Could not find the Soroswap pool')
    this.names.set(pair.value, 'Soroswap pool')
    const floor = (quoted.value as bigint[])[1] / 100n * 95n / 100n / 100_000n * 100_000n
    const typed = [holders[0], soroswap, usdc, xlm, String(floor)]
    return { loaded: await this.deploy(wasm, holders[0], typed, 'floor_swap.wasm'), typed, pool: pair.value }
  }
}

/** The same balances on mainnet now, from a session without our changes. */
export async function onMainnet(rows: Pick<Row, 'asset' | 'address' | 'decimals'>[]) {
  let fresh = await createSession()
  await fresh.getEntries(rows.flatMap(r => [instance(r.asset), ...balanceKeys(r.asset, r.address)]))
  for (let pass = 1; ; pass++) {
    const count = fresh.entryCount
    const raw: (string | null)[] = []
    const values = []
    for (const { asset, address, decimals } of rows) {
      values.push(await fresh.balance(asset, address).then(v => {
        raw.push(String(v))
        return decimal(v, decimals)
      }, e => {
        if (unreachable(e)) throw e
        raw.push(null)
        return 'none'
      }))
    }
    // A balance can discover another trustline or new contract code. Recompute every row together.
    if (fresh.entryCount === count || pass === 3) {
      const ledgers = fresh.ledgers
      return { values, raw, ledger: Math.min(...ledgers), lastLedger: Math.max(...ledgers), at: Date.now() }
    }
    fresh = await fresh.reread()
  }
}

export function constructorFields(wasm: Uint8Array) {
  let spec
  try { spec = sdk.Spec.fromWasm(wasm) } catch { throw Error('This file is not a Soroban contract') }
  return functions(spec).find(f => f.name === '__constructor')?.fields ?? []
}
export function constructorValues(spec: sdk.Spec, typed: string[]) {
  const form = functions(spec).find(f => f.name === '__constructor')
  return form ? toArgs(spec, '__constructor', form.fields, typed) : []
}
