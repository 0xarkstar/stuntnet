import { contract, xdr } from '@stellar/stellar-sdk'

type Type = xdr.ScSpecTypeDef
type Spec = contract.Spec
export type Kind = 'address' | 'integer' | 'bool' | 'text' | 'hex' | 'json'
export interface Field { name: string, type: string, kind: Kind, optional: boolean, value: string, help: string }

const integers = /^scSpecType(U32|I32|U64|I64|U128|I128|U256|I256|Timepoint|Duration)$/
const inner = (t: Type): Type => t.type === 'scSpecTypeOption' ? t.option.valueType : t

function kind(t: Type): Kind {
  if (integers.test(t.type)) return 'integer'
  switch (t.type) {
    case 'scSpecTypeAddress': case 'scSpecTypeMuxedAddress': return 'address'
    case 'scSpecTypeBool': return 'bool'
    case 'scSpecTypeString': case 'scSpecTypeSymbol': return 'text'
    case 'scSpecTypeBytes': case 'scSpecTypeBytesN': return 'hex'
    default: return 'json'
  }
}

function entry(spec: Spec, name: string) {
  return spec.entries.find(e => e.type !== 'scSpecEntryFunctionV0' && e.type !== 'scSpecEntryEventV0' && e.value.name.toString() === name)
}

/** A JSON starting point that already has the right shape. */
function sample(spec: Spec, t: Type, depth = 0): unknown {
  switch (kind(t)) {
    case 'integer': return /U32|I32/.test(t.type) ? 0 : '0'
    case 'bool': return false
    case 'address': return 'G… or C…'
    case 'text': case 'hex': return ''
  }
  if (depth > 4) return null
  const next = (t: Type) => sample(spec, t, depth + 1)
  switch (t.type) {
    case 'scSpecTypeVec': return [next(t.vec.elementType)]
    case 'scSpecTypeTuple': return t.tuple.valueTypes.map(next)
    case 'scSpecTypeMap': return [[next(t.map.keyType), next(t.map.valueType)]]
    case 'scSpecTypeUdt': {
      const e = entry(spec, t.udt.name.toString())
      if (e?.type === 'scSpecEntryUdtStructV0') {
        const fields = e.value.fields.map(f => [f.name.toString(), next(f.type)] as const)
        return /^\d+$/.test(fields[0]?.[0]) ? fields.map(f => f[1]) : Object.fromEntries(fields)
      }
      if (e?.type === 'scSpecEntryUdtEnumV0') return e.value.cases[0]?.value
      if (e?.type === 'scSpecEntryUdtUnionV0') {
        const c = e.value.cases[0]
        return { tag: c.value.name.toString(), values: c.type === 'scSpecUdtUnionCaseTupleV0' ? c.value.type.map(next) : undefined }
      }
    }
  }
  return null
}

function help(spec: Spec, t: Type) {
  if (t.type !== 'scSpecTypeUdt') return ''
  const e = entry(spec, t.udt.name.toString())
  if (e?.type === 'scSpecEntryUdtUnionV0') return 'One of ' + e.value.cases.map(c => c.value.name.toString()).join(', ')
  if (e?.type === 'scSpecEntryUdtEnumV0') return e.value.cases.map(c => `${c.value} ${c.name.toString()}`).join(', ')
  return ''
}

export function fields(spec: Spec, fn: string, types: string[]): Field[] {
  return spec.getFunc(fn).inputs.map((input, i) => {
    const t = inner(input.type), k = kind(t), optional = input.type.type === 'scSpecTypeOption'
    return {
      name: input.name.toString(), type: types[i], kind: k, optional,
      value: k === 'json' && !optional ? JSON.stringify(sample(spec, t)) : k === 'bool' ? 'false' : '',
      help: input.doc.toString() || help(spec, t)
    }
  })
}

/** Turn what was typed into the value the contract asks for. */
function read({ name, kind, optional }: Field, text: string): unknown {
  const value = text.trim()
  if (optional && !value) return undefined
  if (!value && kind !== 'text') throw Error(`${name} is empty`)
  switch (kind) {
    case 'integer': {
      const digits = value.replace(/[,_\s]/g, '')
      if (!/^-?\d+$/.test(digits)) throw Error(`${name} must be a whole number`)
      return BigInt(digits)
    }
    case 'bool': return value === 'true'
    case 'hex': {
      const hex = value.replace(/^0x/, '')
      if (!/^([\da-f]{2})*$/i.test(hex)) throw Error(`${name} must be hexadecimal`)
      return Uint8Array.from(hex.match(/../g) ?? [], b => parseInt(b, 16))
    }
    case 'json': try { return JSON.parse(value) } catch { throw Error(`${name} is not valid JSON`) }
    case 'address':
      if (!/^[GCM][A-Z2-7]{55,}$/.test(value)) throw Error(`${name} must be an address that starts with G or C`)
      return value
    default: return text
  }
}

export function toArgs(spec: Spec, fn: string, form: Field[], typed: string[]) {
  return spec.getFunc(fn).inputs.map((input, i) => {
    const value = read(form[i], typed[i] ?? '')
    try {
      return spec.nativeToScVal(value, input.type)
    } catch (e) {
      throw Error(`${form[i].name} does not fit ${form[i].type}: ${(e as Error).message}`)
    }
  })
}

/** Readable text for any returned or emitted value. */
export function show(value: unknown): string {
  if (value === undefined || value === null) return 'nothing'
  if (typeof value === 'string') return value || '""'
  if (typeof value === 'bigint' || typeof value === 'number') return String(value).replace(/\B(?=(\d{3})+$)/g, ',')
  return JSON.stringify(value, (_, v) => {
    if (typeof v === 'bigint') return String(v)
    if (v instanceof Uint8Array) return Array.from(v, b => b.toString(16).padStart(2, '0')).join('')
    return v instanceof Map ? [...v] : v
  }, 1).replace(/\n\s*/g, ' ')
}
