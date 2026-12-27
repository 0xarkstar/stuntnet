import type { contract } from '@stellar/stellar-sdk'

export interface Problem { title: string, detail: string, raw: string }

// Errors of the asset contract that is built into Stellar. It has no spec.
const asset: Record<number, string> = {
  2: 'This asset does not support that operation', 3: 'The asset is already set up',
  4: 'This caller is not allowed to do that', 5: 'The signature was not accepted',
  6: 'The account does not exist', 7: 'The account is not a classic account',
  8: 'The amount cannot be negative', 9: 'The spending allowance is too small or has expired',
  10: 'The balance is too small, or part of it is locked in open offers',
  11: 'The issuer has frozen this balance', 12: 'The amount is too large',
  13: 'The account has not opted in to hold this asset', 14: 'The account must keep a minimum XLM balance',
  15: 'The account holds too many entries'
}
const host: [RegExp, string][] = [
  [/Error\(Budget/, 'The call needs more computing than the network allows'],
  [/Error\(Context/, 'The contract refused to start with these values'],
  [/Error\(Auth/, 'The contract did not accept this caller'],
  [/Error\(Storage, MissingValue/, 'The call looked for something that does not exist on the ledger'],
  [/Error\(WasmVm/, 'The contract stopped itself (a panic in its code)'],
  [/Error\((Value|Object)/, 'The contract received a value it cannot read'],
  [/no such entry|function.*not found/i, 'The contract has no such function'],
  [/Contract or code unavailable|Invalid contract instance/, 'There is no contract at this address'],
  [/unreachable|Host exited/, 'The copy does not support this call yet']
]
const words = (name: string) => {
  const text = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()
  return text[0].toUpperCase() + text.slice(1)
}

/** What the host and core know about a failed call. */
export interface Failure { error?: string, errorContract?: string, errorName?: string }

export async function explain(
  { error: raw = 'Unknown error', errorContract, errorName }: Failure, called: string | undefined,
  specOf: (id: string) => Promise<contract.Spec | 'asset'>, nameOf: (id: string) => string
): Promise<Problem> {
  const code = Number(raw.match(/Error\(Contract, #(\d+)\)/)?.[1])
  if (!code) {
    const known = host.find(([r]) => r.test(raw))?.[1]
    return { title: known ?? raw, detail: known ? raw : '', raw }
  }
  const from = errorContract ?? called
  const where = from && from !== called ? `raised by ${nameOf(from)}` : 'raised by this contract'
  const spec = from && await specOf(from).catch(() => undefined)
  if (spec === 'asset') return { title: asset[code] ?? `Asset error ${code}`, detail: `Error ${code}, ${where}`, raw }
  const match = spec && spec.errorCases().find(c => c.value === code)
  const name = errorName ?? (match && match.name.toString())
  if (!name) return { title: `The contract stopped with error ${code}`, detail: `It gives this error no name, ${where}`, raw }
  const doc = match ? match.doc.toString().trim().replace(/\.$/, '') : ''
  return { title: doc || words(name), detail: `${name}, error ${code}, ${where}`, raw }
}
