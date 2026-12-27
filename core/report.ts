import { contract as sdk, StrKey } from '@stellar/stellar-sdk'
import { z } from 'zod'
import { Session } from './session.ts'
import { catalog } from './known.ts'
import { convert, describe, loadSpec } from './spec.ts'
import { base64 } from './state.ts'
import { DeploymentError, InputError, RpcUnavailable, type CallResult, type Ledger, type Network, type State } from './types.ts'

const contract = z.string().refine(StrKey.isValidContract)
const address = z.string().refine(s => StrKey.isValidContract(s) || StrKey.isValidEd25519PublicKey(s))
const integer = z.string().regex(/^-?\d{1,39}$/)
const status = z.enum(['accepted', 'refused'])
export const notes = { reason: z.string().max(500).optional(), expect: status.optional() }
const title = z.string().trim().min(1)
export const label = z.string().trim().min(1).max(90).optional()
export const heading = {
  title: title.max(90).describe('One sentence stating the finding with its numbers, at most 90 characters.'),
  finding: z.string().trim().min(1).max(1500).describe('Two to four short sentences explaining what happened for a person reviewing the run.'),
  untested: z.string().trim().min(1).max(500).optional().describe('What you did not test.')
}

// JSON numbers outside this range have already lost precision at the transport boundary.
function validJson(value: unknown, depth = 0): boolean {
  if (depth > 32) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'string') return value.length <= 65536
  if (typeof value === 'number') return Number.isSafeInteger(value)
  return typeof value === 'object' && Object.entries(value).every(([k, v]) =>
    k.length <= 256 && k !== '__proto__' && validJson(v, depth + 1))
}
export const argsSchema = z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
  .refine(v => validJson(v), 'Use plain JSON and quote large integers')
const asset = { asset: contract, address }
const input = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('catalog') }),
  z.strictObject({ kind: z.literal('inspectWasm'), wasm: z.base64() }),
  z.strictObject({ kind: z.literal('inspect'), contract }),
  z.strictObject({ kind: z.literal('deploy'), as: address, args: argsSchema,
    wasm: z.base64(), salt: z.base64().length(44).refine(s => s.endsWith('=') && !s.endsWith('==')) }),
  z.strictObject({ kind: z.literal('call'), as: address, contract, fn: z.string().regex(/^\w{1,32}$/), args: argsSchema }),
  z.strictObject({ kind: z.literal('balance'), ...asset }),
  z.strictObject({ kind: z.literal('setBalance'), ...asset, amount: integer }),
  z.strictObject({ kind: z.literal('advance'), seconds: z.int().nonnegative() }),
  z.strictObject({ kind: z.enum(['undo', 'reset']) })
])
const change = z.strictObject({ ...asset, before: integer, after: integer, delta: integer })
const outcome = z.strictObject({
  status, value: z.unknown().refine(v => validJson(v)).optional(), changes: z.array(change).optional(),
  error: z.string().max(1024).optional(), errorContract: contract.optional(), errorName: z.string().max(128).optional()
})
const trial = z.strictObject({ ...notes, label, input, outcome })
// Copies shared before short headlines accepted titles of up to 120 characters.
export const reportSchema = z.strictObject({ ...heading, title: title.max(120), steps: z.array(trial) })
export type Trial = z.infer<typeof trial>
export type TrialOutcome = z.infer<typeof outcome>
export type TrialLog = z.infer<typeof reportSchema>
/** Reuse the world's read set. Never replay against its saved writes. */
export interface Report extends TrialLog {
  network: Network
  initial: Ledger
  base: State
  sources: Record<string, number>
}
export interface Comparison {
  same: boolean
  why: string
  actual?: TrialOutcome
}

export function json(value: unknown, space?: number) {
  return JSON.stringify(value, (_, v) => {
    if (typeof v === 'bigint') return String(v)
    if (v instanceof Uint8Array) return Array.from(v, b => b.toString(16).padStart(2, '0')).join('')
    if (v instanceof Map) return [...v]
    return v
  }, space)
}
const bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0))
export function deployment(wasm: Uint8Array, as: string, args: z.infer<typeof argsSchema>) {
  return { kind: 'deploy' as const, wasm: base64(wasm), salt: base64(crypto.getRandomValues(new Uint8Array(32))), as, args }
}

export function wasmFunctions(wasm: Uint8Array) {
  try {
    return describe(sdk.Spec.fromWasm(wasm))
  } catch {
    throw new InputError('This file is not a Soroban contract')
  }
}

export async function runTrial(session: Session, request: Trial['input']): Promise<{
  outcome: TrialOutcome, call?: CallResult, diagnostics?: string[]
}> {
  const i = input.parse(request)
  const accepted = (value: unknown) => ({ outcome: { status: 'accepted' as const, value } })
  try {
    switch (i.kind) {
      case 'catalog': return accepted(catalog)
      case 'inspectWasm': return accepted(wasmFunctions(bytes(i.wasm)))
      case 'inspect': return accepted(await session.spec(i.contract))
      case 'deploy': return accepted(await session.deploy({
        wasm: bytes(i.wasm), as: i.as, constructorArgs: i.args, salt: bytes(i.salt)
      }))
      case 'call': {
        const spec = await loadSpec(i.contract, async keys => {
          const entries = await session.getEntries(keys)
          if (!entries[keys[0]]) throw new InputError('This contract or its code is not on this copy. Check its address or deploy it again.')
          return entries
        })
        let args
        try {
          args = convert(spec, i.fn, i.args)
        } catch {
          throw new InputError('Check the function name and argument types with inspect')
        }
        const call = await session.call({ ...i, args })
        const outcome: TrialOutcome = call.ok
          ? { status: 'accepted', value: JSON.parse(json(call.value ?? null)), changes: JSON.parse(json(call.changes)) }
          : { status: 'refused', error: call.error?.slice(0, 1024), errorContract: call.errorContract, errorName: call.errorName }
        return { outcome, call, diagnostics: call.diagnostics }
      }
      case 'balance': return accepted(String(await session.balance(i.asset, i.address)))
      case 'setBalance':
        await session.setBalance(i.asset, i.address, BigInt(i.amount))
        return accepted(i.amount)
      case 'advance':
        session.advance(i.seconds)
        return accepted({ ledger: session.ledger, time: session.closeTime })
      case 'undo': session.undo(); return accepted(session.history.length)
      case 'reset': session.reset(); return accepted(session.history.length)
    }
  } catch (e) {
    if (e instanceof RpcUnavailable) throw e
    if (e instanceof DeploymentError) {
      return { outcome: { status: 'refused', error: e.message.slice(0, 1024),
        errorContract: e.errorContract, errorName: e.errorName }, diagnostics: e.diagnostics }
    }
    if (i.kind === 'balance' || i.kind === 'inspect') {
      return { outcome: { status: 'refused', error: (e as Error).message.slice(0, 1024) } }
    }
    throw e
  }
}

export async function replay(report: Report, progress?: (result: Comparison) => void): Promise<Comparison[]> {
  const { network, initial, base, sources } = report
  const session = new Session(network, initial, async keys => {
    if (keys.some(k => !Object.hasOwn(base, k))) throw new RpcUnavailable('Missing recorded ledger entry')
    return { base: Object.fromEntries(keys.map(k => [k, base[k]])), sources }
  })
  const results: Comparison[] = []
  for (const { input, outcome } of report.steps) {
    try {
      const { outcome: actual } = await runTrial(session, input)
      const fields = Object.keys({ ...outcome, ...actual }) as (keyof TrialOutcome)[]
      const changed = fields.filter(key => json(actual[key]) !== json(outcome[key]))
      results.push({ same: !changed.length, why: changed.length ? 'Different ' + changed.join(', ') : 'Same outcome', actual })
    } catch (e) {
      results.push({ same: false, why: e instanceof RpcUnavailable ? e.message : 'Could not repeat step' })
    }
    progress?.(results.at(-1)!)
  }
  return results
}
