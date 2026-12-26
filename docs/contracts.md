# Mainnet contracts

[`known`](../core/known.ts) lists examples on Stellar mainnet. You can also pass a contract address directly to the session. Testnet uses different addresses.

| Export | Where to verify the address |
| --- | --- |
| `soroswap` | [Soroswap mainnet deployments](https://github.com/soroswap#readme), `SoroswapRouter` |
| `aquarius` | [Aquarius addresses and networks](https://docs.aqua.network/developers/reference/addresses-and-networks), Mainnet → AMM router |
| `blend` | [Blend mainnet deployments](https://github.com/blend-capital/blend-utils/blob/main/mainnet.contracts.json), `ids.FixedV2` |
| `usdc` | [Circle's Stellar issuer](https://developers.circle.com/stablecoins/usdc-contract-addresses) and [Stellar's mainnet USDC contract](https://developers.stellar.org/docs/build/agentic-payments/x402) |
| `xlm` | [Stellar's native asset example](https://stellar.org/blog/developers/money-token-transfer-processor) |

[Stellar Asset Contract addresses](https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/assets) depend on the asset and network. To reproduce both with the JavaScript SDK, run

```js
import { Asset, Networks } from '@stellar/stellar-sdk'

const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
console.log(new Asset('USDC', issuer).contractId(Networks.PUBLIC))
console.log(Asset.native().contractId(Networks.PUBLIC))
```
