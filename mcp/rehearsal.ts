import { open, readFile, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, resolve } from 'node:path'
import { StrKey } from '@stellar/stellar-sdk'
import { InputError, RpcUnavailable, catalog, soroswap, usdc, xlm, type Trial, type TrialLog } from '@stuntnet/core'
import { deployment, runTrial, wasmFunctions } from '../core/report.ts'
import { base64 } from '../core/state.ts'
import { Bench, decimal, onMainnet } from '../shared/bench.ts'
import { longest, unreachable } from '../shared/common.ts'
import { copies } from '../shared/copies.ts'
import { trouble } from '../shared/format.ts'
import { balanceKeys, instance, sampleKeys } from '../shared/hints.ts'

export function id(name: string) {
  const found = catalog.contracts.find(c => c.name.toLowerCase() === name.trim().toLowerCase())
  if (found) return found.address
  if (!StrKey.isValidContract(name)) throw new InputError('Use a C address or a name from catalog')
  return name
}

async function local(path: string) {
  try {
    const file = await stat(path)
    if (!path.endsWith('.wasm') || !file.isFile() || file.size > 16 * 1024 * 1024) throw Error()
    return await readFile(path)
  } catch {
    throw new InputError('Expected a readable Soroban .wasm file. Use its absolute path.')
  }
}

type Notes = Pick<Trial, 'reason' | 'expect' | 'label'>
type Pair = { asset: string, address: string }

function balanceHints({ asset, address }: Pair) {
  return asset === usdc || asset === xlm ? [instance(asset), ...balanceKeys(asset, address)] : [instance(asset)]
}

type Detail = { mainnet?: boolean, diagnostics?: boolean }
const page = 'https://0xarkstar.github.io/stuntnet/'

export class Rehearsal {
  private reads = copies(true)
  private entries = async (keys: string[], refresh?: boolean) => {
    try {
      return await this.reads.entries(keys, refresh)
    } catch (e) {
      if (unreachable(e)) throw e
      throw new RpcUnavailable('Invalid public server response', { cause: e })
    }
  }
  private bench?: Bench
  private steps: Trial[] = []
  private removed = new Map<string, 'undo' | 'reset'>()

  catalog() {
    this.steps.push({ input: { kind: 'catalog' }, outcome: { status: 'accepted', value: catalog } })
    return catalog
  }

  async inspect(path: string) {
    const wasm = await local(path)
    const functions = wasmFunctions(wasm)
    this.steps.push({ input: { kind: 'inspectWasm', wasm: base64(wasm) }, outcome: { status: 'accepted', value: functions } })
    return { functions }
  }

  async deploy(path: string, as: string, args: ReturnType<typeof deployment>['args'], notes: Notes, detail: Detail) {
    const wasm = await local(path)
    const functions = wasmFunctions(wasm)
    const constructor = functions.find(f => f.name === '__constructor')
    if (Object.keys(args).length !== (constructor?.inputs.length ?? 0)) {
      throw new InputError('Expected constructor arguments ' + JSON.stringify(constructor?.inputs ?? []))
    }
    const label = notes.label ?? basename(path).trim().slice(0, 90)
    const response = await this.run(deployment(wasm, as, constructor ? args : []), { ...notes, label }, detail)
    return { ...response, functions: functions.filter(f => !f.name.startsWith('__')) }
  }

  private async open(hints: string[] = []) {
    if (!this.bench) {
      try {
        this.bench = new Bench(await this.reads.open(hints, this.entries))
      } catch (e) {
        if (unreachable(e) || e instanceof InputError) throw e
        throw new RpcUnavailable('Invalid public server response', { cause: e })
      }
    } else if (hints.length) await this.entries(hints)
    return this.bench
  }

  private checkDeployment(contract: string) {
    const action = this.removed.get(contract)
    if (action) throw new InputError('This contract is not on this copy. The ' + action + ' removed its deployment. Deploy it again.')
  }

  private checkBalance({ asset, address }: Pair) {
    this.checkDeployment(asset)
    this.checkDeployment(address)
  }

  async balances(pairs: Pair[], notes: Notes, detail: Detail) {
    for (const pair of pairs) this.checkBalance(pair)
    const bench = await this.open()
    await bench.session.getEntries(pairs.flatMap(balanceHints))
    const rows = []
    for (const pair of pairs) rows.push({ ...pair, ...await this.run({ kind: 'balance', ...pair }, notes) })
    if (!detail.mainnet) return rows
    try {
      const live = await onMainnet(rows.map(row => ({ ...row, decimals: 'decimals' in row ? row.decimals : 0 })))
      return rows.map((row, i) => 'decimals' in row
        ? { ...row, mainnet: { value: live.values[i], raw: live.raw[i], ledger: live.ledger } } : row)
    } catch (e) {
      const comparisonUnavailable = unreachable(e) ? trouble(e) : 'Could not read balance details.'
      return rows.map(row => ({ ...row, comparisonUnavailable }))
    }
  }

  async run(input: Trial['input'], { reason, expect, label }: Notes = {}, detail: Detail = {}) {
    const hints = (input.kind === 'call' || input.kind === 'deploy') &&
      (JSON.stringify(input.args).includes(soroswap) || (input.kind === 'call' && input.contract === soroswap))
      ? sampleKeys(input.as) : []
    if (input.kind === 'call' || input.kind === 'inspect') this.checkDeployment(input.contract)
    if (input.kind === 'balance') this.checkBalance(input)
    const bench = await this.open(hints)
    const { session } = bench
    if (input.kind === 'balance') await session.getEntries(balanceHints(input))
    const undone = input.kind === 'undo' ? session.history.at(-1) ?? null : undefined
    if (input.kind === 'reset' || input.kind === 'undo') {
      const removed = input.kind === 'reset' ? session.history : [undone]
      for (const item of removed) if (item?.kind === 'deploy') this.removed.set(item.contract, input.kind)
    }
    if (undone?.kind === 'call') delete undone.ret
    const { outcome, call, diagnostics } = await runTrial(session, input)
    this.steps.push({ input, reason, expect, label, outcome })
    const ledgers = session.ledgers
    const answer = {
      ...outcome, undone, ledgers, mixed: ledgers.length > 1, metExpectation: expect ? outcome.status === expect : undefined,
      diagnostics: detail.diagnostics ? diagnostics : undefined
    }
    // Metadata and comparison reads happen after commit. A failed comparison must
    // never induce a client to repeat an already accepted sale.
    try {
      if (input.kind === 'call' && call) {
        const { text, rows, problem } = await bench.result(call, input.as, input.contract)
        const live = detail.mainnet && rows.length ? await onMainnet(rows) : undefined
        const changes = rows.map((row, n) => {
          const { before, after, delta } = call.changes[n]
          return {
            ...row, delta: decimal(delta, row.decimals), raw: { before, after, delta },
            mainnet: live && { value: live.values[n], raw: live.raw[n] }
          }
        })
        return { ...answer, summary: text, detail: problem?.detail || undefined, changes, mainnetLedger: live?.ledger }
      }
      if ((input.kind === 'balance' || input.kind === 'setBalance') && outcome.status === 'accepted') {
        const { symbol, decimals } = await bench.token(input.asset)
        const live = detail.mainnet && await onMainnet([{ ...input, decimals }])
        return { ...answer, symbol, decimals, amount: decimal(BigInt(String(outcome.value)), decimals),
          mainnet: live ? { value: live.values[0], raw: live.raw[0], ledger: live.ledger } : undefined }
      }
      return answer
    } catch (e) {
      return { ...answer, comparisonUnavailable: unreachable(e) ? trouble(e) : 'Could not read balance details.' }
    }
  }

  async handover({ title, finding, untested }: Omit<TrialLog, 'steps'>) {
    if (!this.bench) throw new InputError('Run a trial before handover')
    const world = await this.bench.session.exportWorld({ title, finding, untested, steps: this.steps })
    const link = page + '#w=' + world
    const summary = { title, finding, untested, steps: this.steps.length,
      refused: this.steps.filter(s => s.outcome.status === 'refused').length,
      note: 'A clean run is not an audit. Share privately. The copy contains your Wasm and trial data.' }
    if (link.length <= longest) return { ...summary, link }
    const name = 'copy-' + crypto.randomUUID() + '.stuntnet'
    async function save(file: string, fallback?: string): Promise<string> {
      let handle
      try {
        handle = await open(file, 'wx', 0o600)
        try { await handle.writeFile(world) } finally { await handle.close() }
        return file
      } catch (error) {
        if (handle) await unlink(file)
        if (fallback) return save(fallback)
        throw error
      }
    }
    // Some clients start the server in a folder it cannot write to.
    const file = await save(resolve(name), resolve(tmpdir(), name))
    return { ...summary, file, link: page + '#workbench', open: 'Link too long. Drop the file on the workbench.' }
  }
}
