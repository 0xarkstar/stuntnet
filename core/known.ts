// Stellar mainnet deployments. Sources and asset derivation are in docs/contracts.md.
export const soroswap = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH'
export const aquarius = 'CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK'
export const blend = 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD'
export const usdc = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'
export const xlm = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'

export const known = [
  { name: 'Soroswap Router', address: soroswap },
  { name: 'Aquarius Router', address: aquarius },
  { name: 'Blend Fixed V2 Pool', address: blend },
  { name: 'USDC', address: usdc },
  { name: 'XLM', address: xlm },
] as const
