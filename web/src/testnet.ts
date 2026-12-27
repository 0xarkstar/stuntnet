import { contract as sdk, Address, hash, Keypair, Networks, Operation, rpc, scValToNative, TransactionBuilder, xdr } from '@stellar/stellar-sdk'
import { createSession, soroswap, usdc, xlm } from '@stuntnet/core'
import { constructorValues, functions } from '../../shared/bench.ts'
import { show, toArgs } from '../../shared/spec.ts'

/** Testnet has its own deployments. Soroswap publishes these in soroswap/core. */
const twins: Record<string, string> = {
  [soroswap]: 'CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD',
  [usdc]: 'CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F',
  [xlm]: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
}
// Lives only in this worker's memory and is gone when the tab closes.
const key = Keypair.random()
const server = new rpc.Server('https://soroban-testnet.stellar.org')

/** Swap what has a counterpart on testnet and say which values were changed. */
export function translate(typed: string[], caller: string) {
  const swaps = Object.entries({ ...twins, [caller]: key.publicKey() })
  const values = typed.map(v => swaps.reduce((text, [from, to]) => text.replaceAll(from, to), v))
  return { account: key.publicKey(), values, changed: values.map((v, i) => v !== typed[i]) }
}

async function missing(typed: string[]) {
  const ids = [...new Set(typed.join(' ').match(/\bC[A-Z2-7]{55}\b/g) ?? [])]
  if (!ids.length) return []
  const session = await createSession({ network: 'testnet' })
  const keys = ids.map(id => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent
  })).toXDR('base64'))
  const entries = await session.getEntries(keys)
  return ids.filter((_, i) => !entries[keys[i]])
}

async function submit(operation: xdr.Operation) {
  const account = await server.getAccount(key.publicKey())
  const tx = new TransactionBuilder(account, { fee: '10000000', networkPassphrase: Networks.TESTNET })
    .addOperation(operation).setTimeout(120).build()
  const ready = await server.prepareTransaction(tx)
  ready.sign(key)
  const sent = await server.sendTransaction(ready)
  if (sent.status !== 'PENDING') throw Error('Testnet refused the transaction: ' + sent.status)
  const done = await server.pollTransaction(sent.hash, { attempts: 40 })
  if (done.status !== 'SUCCESS') throw Error(`Transaction ${sent.hash} did not succeed on testnet (${done.status})`)
  return { hash: sent.hash, value: done.returnValue }
}

export interface Published { contract: string, upload: string, create: string, call?: { fn: string, value: string, hash: string } }

/** Upload and create the contract with a throwaway account, then call it once if asked. */
export async function publish(
  { wasm, typed, call }: { wasm: Uint8Array, typed: string[], call?: { fn: string, typed: string[] } },
  say: (step: string) => void
): Promise<Published> {
  const spec = sdk.Spec.fromWasm(wasm)
  const constructorArgs = constructorValues(spec, typed)
  say('Checking the addresses on testnet')
  const gone = await missing(typed)
  if (gone.length) throw Error(`Testnet has no contract at ${gone.join(', ')}. Put a testnet address there`)
  say('Getting play money from the faucet')
  await server.getAccount(key.publicKey()).catch(async () => {
    const res = await fetch('https://friendbot.stellar.org/?addr=' + key.publicKey())
    if (!res.ok) throw Error('The testnet faucet did not give any money. Try again in a minute')
  })
  say('Uploading the file')
  const upload = await submit(Operation.uploadContractWasm({ wasm }))
  say('Creating the contract')
  const create = await submit(Operation.createCustomContract({
    address: new Address(key.publicKey()), wasmHash: hash(wasm), constructorArgs,
    salt: crypto.getRandomValues(new Uint8Array(32))
  }))
  const contract = Address.fromScVal(create.value!).toString()
  const out: Published = { contract, upload: upload.hash, create: create.hash }
  if (call) {
    say('Calling it once')
    const form = functions(spec).find(f => f.name === call.fn)!
    const r = await submit(Operation.invokeContractFunction({
      contract, function: call.fn, args: toArgs(spec, call.fn, form.fields, call.typed)
    }))
    out.call = { fn: call.fn, value: show(scValToNative(r.value!)), hash: r.hash }
  }
  return out
}
