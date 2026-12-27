import { Address, Asset, Contract, xdr } from '@stellar/stellar-sdk'
import { soroswap, usdc, xlm } from '@stuntnet/core'
import { enc } from '../../core/state.ts'

export const pool = 'CAM7DY53G63XA4AJRS24Z6VFYAFSSF76C3RZ45BE5YU3FQS5255OOABP'
export const blnd = 'CD25MNVTZDL4Y3XBCPCJXGXATV5WUHHOWMYFF4YBEGU5FCPGMYTVG5JY'
const assets = new Map([
  [usdc, new Asset('USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN')],
  [blnd, new Asset('BLND', 'GDJEHTBE6ZHUXSWFI642DCGLUOECLHPF3KSXHPXTSTJ7E3JF6MQ5EZYY')]
])

export const instance = (id: string) => enc(new Contract(id).getFootprint())
export const codeKey = (hash: Uint8Array) => enc(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash })))
export function dataKey(id: string, key: xdr.ScVal, durability = xdr.ContractDataDurability.persistent) {
  return enc(xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(id).toScAddress(), durability, key
  })))
}
export function balanceKeys(asset: string, address: string) {
  const owner = new Address(address).toScAddress()
  if (owner.type === 'scAddressTypeContract' || (asset !== xlm && !assets.has(asset))) {
    return [dataKey(asset, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), xdr.ScVal.scvAddress(owner)]))]
  }
  if (owner.type !== 'scAddressTypeAccount') return []
  if (asset === xlm) return [enc(xdr.LedgerKey.account(new xdr.LedgerKeyAccount(owner)))]
  const token = assets.get(asset)!
  return [enc(xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({
    accountId: owner.accountId, asset: token.toTrustLineXdrObject()
  })))]
}

// The router and pair can be upgraded. Their instances always decide which code runs.
export const quoteKeys = [instance(soroswap), instance(pool), ...[
  '4c3db3ebd2d6a2ab23de1f622eaabb39501539b4611b68622ec4e47f76c4ba07',
  '18051456816b66f12e773a56f77c5794fac1b1fb7ab6e22d4fad5a412770f73e'
].map(id => codeKey(Uint8Array.from(id.match(/../g)!, b => parseInt(b, 16))))]

export function issuerKey(asset: string) {
  return balanceKeys(xlm, assets.get(asset)!.issuer!)[0]
}
export function sampleKeys(caller: string) {
  return [...quoteKeys, issuerKey(usdc), ...[usdc, xlm].flatMap(asset =>
    [instance(asset), ...balanceKeys(asset, caller), ...balanceKeys(asset, pool)])]
}
