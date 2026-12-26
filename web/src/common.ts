// Large USDC accounts on mainnet. The balance shown is always read live.
export const holders = [
  'GAFK7XFZHMLSNV7OJTBO7BAIZA66X6QIBV5RMZZYXK4Q7ZSO52J5C3WQ',
  'GBYEQK4GKIQ6PW7YGM6SNN5SGKNJ2ZPOIOJ3RXAHHKHQAHV4I66TXO6S'
]
export const unit = 10_000_000n
/** Whether Stellar's public servers failed, rather than the call itself. */
export const unreachable = (e: unknown) => e instanceof Error && e.name === 'RpcUnavailable'
