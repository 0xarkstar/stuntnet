import { Address, Asset, Contract, Networks, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk'
import { enc } from './state.ts'
import { InputError } from './types.ts'
import type { BalanceChange, Ledger, Network, Pair, State } from './types.ts'

const maxClassic = (1n << 63n) - 1n
const decode = (p: Pair | null) => p && xdr.LedgerEntry.fromXDR(p[0], 'base64')

function balance(pair: Pair | null, passphrase: string) {
  const d = decode(pair)?.data
  if (d?.type === 'account' || d?.type === 'trustline') {
    const line = d.type === 'trustline' ? d.trustLine : d.account
    const credit = 'asset' in line && line.asset
    if (credit && credit.type === 'assetTypePoolShare') return
    const asset = credit ? Asset.fromOperation(credit) : Asset.native()
    return {
      address: Address.account(line.accountId.ed25519.value).toString(),
      asset: asset.contractId(passphrase), amount: line.balance
    }
  }
  if (d?.type !== 'contractData') return
  const { contract, key, val } = d.contractData
  if (key.type !== 'scvVec' || key.vec?.length !== 2 || val.type !== 'scvMap') return
  const [tag, owner] = key.vec
  if (tag.type !== 'scvSymbol' || tag.sym.toString() !== 'Balance' || owner.type !== 'scvAddress') return
  const amount = val.map?.find(e => e.key.type === 'scvSymbol' && e.key.sym.toString() === 'amount')?.val
  if (amount?.type === 'scvI128') {
    return {
      asset: Address.fromScAddress(contract).toString(), address: Address.fromScVal(owner).toString(),
      amount: scValToNative(amount) as bigint
    }
  }
}

export function balanceChanges(before: State, writes: State, network: Network): BalanceChange[] {
  const passphrase = network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET
  const changes: BalanceChange[] = []
  for (const [key, pair] of Object.entries(writes)) {
    const previous = balance(before[key], passphrase)
    const next = balance(pair, passphrase)
    const token = next ?? previous
    const from = previous?.amount ?? 0n
    const to = next?.amount ?? 0n
    if (token && from !== to) {
      changes.push({ asset: token.asset, address: token.address, before: from, after: to, delta: to - from })
    }
  }
  return changes
}

type Read = (keys: string[]) => Promise<State>

async function classicAsset(get: Read, id: string) {
  if (id === Asset.native().contractId(Networks.PUBLIC) || id === Asset.native().contractId(Networks.TESTNET)) {
    return Asset.native()
  }
  if (!StrKey.isValidContract(id)) throw new InputError('Expected XLM, native or an asset contract address')
  const key = enc(new Contract(id).getFootprint())
  const data = decode((await get([key]))[key])?.data
  const val = data?.type === 'contractData' && data.contractData.val
  if (!val || val.type !== 'scvContractInstance' || val.instance.executable.type !== 'contractExecutableStellarAsset') {
    throw new InputError('Balance overrides require a Stellar asset contract')
  }
  const info = val.instance.storage?.find(e => e.key.type === 'scvSymbol' && e.key.sym.toString() === 'METADATA')
  const name = info && scValToNative(info.val).name
  if (name === 'native') return Asset.native()
  if (typeof name !== 'string' || !name.includes(':')) throw Error('Invalid Stellar asset metadata')
  const [code, issuer] = name.split(':')
  return new Asset(code, issuer)
}

export async function override(
  get: Read, ledger: Ledger, asset: string, address: string, amount: bigint
): Promise<State> {
  const owner = new Address(address).toScAddress()
  const isContract = owner.type === 'scAddressTypeContract'
  if (typeof amount !== 'bigint' || amount < 0n || amount > (isContract ? (1n << 127n) - 1n : maxClassic)) {
    throw new InputError('Balance out of range')
  }
  const token = await classicAsset(get, asset)
  if (token.issuer === address) throw new InputError('The issuer has no trustline for its own asset')

  async function write(key: xdr.LedgerKey, update: (data?: xdr.LedgerEntryData) => xdr.LedgerEntryData) {
    const k = enc(key)
    const pair = (await get([k]))[k]
    const old = decode(pair)
    const entry = new xdr.LedgerEntry({
      lastModifiedLedgerSeq: ledger.seq, data: update(old?.data), ext: old?.ext ?? xdr.LedgerEntryExt.v0()
    })
    const ttl = isContract ? Math.max(ledger.seq + ledger.persistent - 1, pair?.[1] ?? 0) : null
    return { [k]: [enc(entry), ttl] as Pair }
  }

  if (isContract) {
    const key = new xdr.LedgerKeyContractData({
      contract: new Address(asset).toScAddress(), durability: xdr.ContractDataDurability.persistent,
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), xdr.ScVal.scvAddress(owner)])
    })
    return write(xdr.LedgerKey.contractData(key), d => {
      const fields = d?.type === 'contractData' ? scValToNative(d.contractData.val) : { authorized: true, clawback: false }
      const val = nativeToScVal({ ...fields, amount }, {
        type: { amount: ['symbol', 'i128'], authorized: ['symbol', 'bool'], clawback: ['symbol', 'bool'] }
      })
      return xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({ ...key, ext: xdr.ExtensionPoint.v0(), val }))
    })
  }
  if (owner.type !== 'scAddressTypeAccount') throw Error('Expected a G or C address')
  const { accountId } = owner
  // The local override replaces an order-backed balance. Retaining open-offer
  // liabilities could make even a read fail the host's min/max balance check.
  const liabilities = new xdr.Liabilities({ buying: 0n, selling: 0n })
  if (token.isNative()) {
    return write(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })), d => {
      const account = d?.type === 'account' ? d.account : {
        accountId, seqNum: BigInt(ledger.seq) << 32n, numSubEntries: 0,
        inflationDest: null, flags: 0, homeDomain: '', thresholds: Uint8Array.of(1, 0, 0, 0),
        signers: [], ext: xdr.AccountEntryExt.v0()
      }
      let ext = account.ext
      let reserves = 2 + account.numSubEntries
      if (ext.type === 'v1') {
        const sponsors = ext.v1.ext
        if (sponsors.type === 'v2') reserves += sponsors.v2.numSponsoring - sponsors.v2.numSponsored
        ext = xdr.AccountEntryExt.v1(new xdr.AccountEntryExtensionV1({ ...ext.v1, liabilities }))
      }
      if (amount < BigInt(reserves) * BigInt(ledger.reserve)) throw new InputError('Balance below minimum XLM reserve')
      return xdr.LedgerEntryData.account(new xdr.AccountEntry({ ...account, ext, balance: amount }))
    })
  }
  const key = new xdr.LedgerKeyTrustLine({ accountId, asset: token.toTrustLineXdrObject() })
  return write(xdr.LedgerKey.trustline(key), d => {
    const trustLine = d?.type === 'trustline' ? d.trustLine : {
      ...key, limit: maxClassic, flags: xdr.TrustLineFlags.authorizedFlag.value, ext: xdr.TrustLineEntryExt.v0()
    }
    let ext = trustLine.ext
    if (ext.type === 'v1') ext = xdr.TrustLineEntryExt.v1(new xdr.TrustLineEntryV1({ ...ext.v1, liabilities }))
    const limit = amount > trustLine.limit ? amount : trustLine.limit
    return xdr.LedgerEntryData.trustline(new xdr.TrustLineEntry({ ...trustLine, ext, limit, balance: amount }))
  })
}
