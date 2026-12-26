import { contract, Contract, StrKey, xdr } from '@stellar/stellar-sdk'
import type { Call, EngineResult, FunctionSpec, State } from './types.ts'
import { enc } from './state.ts'

// Stellar Asset Contracts have no WASM spec section.
function assetSpec() {
  const t = xdr.ScSpecTypeDef
  const address = t.scSpecTypeAddress(), amount = t.scSpecTypeI128(), bool = t.scSpecTypeBool()
  function fn(name: string, args: Record<string, xdr.ScSpecTypeDef>, output?: xdr.ScSpecTypeDef) {
    return xdr.ScSpecEntry.scSpecEntryFunctionV0(new xdr.ScSpecFunctionV0({
      name, doc: '', outputs: output ? [output] : [],
      inputs: Object.entries(args).map(([name, type]) => new xdr.ScSpecFunctionInputV0({ name, type, doc: '' }))
    }))
  }
  const from = address, to = address, spender = address
  return new contract.Spec([
    fn('balance', { id: address }, amount), fn('transfer', { from, to, amount }),
    fn('transfer_from', { spender, from, to, amount }), fn('allowance', { from, spender }, amount),
    fn('approve', { from, spender, amount, expiration_ledger: t.scSpecTypeU32() }),
    fn('burn', { from, amount }), fn('burn_from', { spender, from, amount }),
    fn('mint', { to, amount }), fn('clawback', { from, amount }), fn('admin', {}, address),
    fn('set_admin', { new_admin: address }), fn('authorized', { id: address }, bool),
    fn('set_authorized', { id: address, authorize: bool }),
    fn('name', {}, t.scSpecTypeString()), fn('symbol', {}, t.scSpecTypeString()),
    fn('decimals', {}, t.scSpecTypeU32())
  ])
}

export async function loadSpec(id: string | xdr.ContractExecutable, get: (keys: string[]) => Promise<State>) {
  async function entry(key: xdr.LedgerKey) {
    const k = enc(key)
    const pair = (await get([k]))[k]
    if (!pair) throw Error('Contract or code unavailable')
    return xdr.LedgerEntry.fromXDR(pair[0], 'base64').data
  }
  let exec: xdr.ContractExecutable
  if (typeof id === 'string') {
    const data = await entry(new Contract(id).getFootprint())
    if (data.type !== 'contractData' || data.contractData.val.type !== 'scvContractInstance') {
      throw Error('Invalid contract instance')
    }
    exec = data.contractData.val.instance.executable
  } else exec = id
  if (exec.type === 'contractExecutableStellarAsset') return assetSpec()
  if (exec.type !== "contractExecutableWasm") throw Error("External spec unavailable")
  const code = await entry(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: exec.wasmHash })))
  if (code.type !== 'contractCode') throw Error('Invalid contract code')
  return contract.Spec.fromWasm(code.contractCode.code)
}

function diagnosticEvents(diagnostics: string[]) {
  return diagnostics.map(raw => xdr.DiagnosticEvent.fromXDR(raw, 'base64').event)
    .filter(event => event.type === xdr.ContractEventType.diagnostic)
}

export function constructorFailure(result: EngineResult) {
  const events = diagnosticEvents(result.diagnostics)
  const call = events.find(event => {
    const [tag, , fn] = event.body.v0.topics
    return tag?.type === 'scvSymbol' && tag.sym.toString() === 'fn_call' &&
      fn?.type === 'scvSymbol' && fn.sym.toString() === '__constructor'
  })
  const address = call?.body.v0.topics[1]
  const id = address?.type === 'scvBytes' ? StrKey.encodeContract(address.bytes.value) : undefined
  // The host wraps the constructor's returned error in a top-level Context error.
  const wrapper = events.find(event => {
    const [tag, value] = event.body.v0.topics
    return !event.contractId && tag?.type === 'scvSymbol' && tag.sym.toString() === 'error' &&
      value?.type === 'scvError' && value.error.type === 'sceContext'
  })
  const data = wrapper?.body.v0.data
  const cause = data?.type === 'scvVec' && data.vec?.[1]
  const error = cause && cause.type === 'scvError' && cause.error.type === 'sceContract'
    ? 'Error(Contract, #' + cause.error.contractCode + ')' : result.error ?? 'Contract creation failed'
  return { id, error }
}

export async function contractError(error: string, diagnostics: string[], state: State,
  creating?: { id: string, executable: xdr.ContractExecutable }) {
  const match = /^Error\(Contract, #(\d+)\)$/.exec(error)
  if (!match) return
  const code = Number(match[1])
  // A caller can catch a nested failure and return a different contract error.
  const origin = diagnosticEvents(diagnostics).find(event => {
    const [tag, value] = event.body.v0.topics
    return tag?.type === 'scvSymbol' && tag.sym.toString() === 'error' &&
      value?.type === 'scvError' && value.error.type === 'sceContract' && value.error.contractCode === code
  })
  if (!origin?.contractId) return
  const errorContract = StrKey.encodeContract(origin.contractId.value)
  // Only the new contract lacks a saved instance. Nested calls use their own specs.
  const target = creating?.id === errorContract ? creating.executable : errorContract
  // Never replace the host error or fetch more state to label it.
  const spec = await loadSpec(target, async () => state).catch(() => undefined)
  const cases = spec?.errorCases().filter(c => c.value === code)
  const errorName = cases?.length === 1 ? cases[0].name.toString() : undefined
  return { errorContract, errorName }
}

function typeName(t: xdr.ScSpecTypeDef): string {
  switch (t.type) {
    case 'scSpecTypeVec': return 'vec<' + typeName(t.vec.elementType) + '>'
    case 'scSpecTypeOption': return 'option<' + typeName(t.option.valueType) + '>'
    case 'scSpecTypeMap': return 'map<' + typeName(t.map.keyType) + ',' + typeName(t.map.valueType) + '>'
    case 'scSpecTypeUdt': return t.udt.name.toString()
    case 'scSpecTypeTuple': return '(' + t.tuple.valueTypes.map(typeName).join(',') + ')'
    case 'scSpecTypeResult': return 'result<' + typeName(t.result.okType) + ',' + typeName(t.result.errorType) + '>'
    case 'scSpecTypeBytesN': return 'bytes' + t.bytesN.n
    default: return t.type.slice('scSpecType'.length).toLowerCase()
  }
}
export function describe(spec: contract.Spec): FunctionSpec[] {
  return spec.funcs().map(fn => ({
    name: fn.name.toString(),
    inputs: fn.inputs.map(input => ({ name: input.name.toString(), type: typeName(input.type) })),
    outputs: fn.outputs.map(typeName)
  }))
}
export function convert(spec: contract.Spec, fn: string, args: Call['args']) {
  const inputs = spec.getFunc(fn).inputs
  const values = Array.isArray(args) ? args : inputs.map(i => (args as Record<string, unknown>)[i.name.toString()])
  if (values.length !== inputs.length) throw Error('Wrong argument count')
  return inputs.map((input, i) => {
    const value = values[i]
    return xdr.ScVal.is(value) ? value : spec.nativeToScVal(value, input.type)
  })
}
