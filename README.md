# Stuntnet

Stuntnet runs a private, writable copy of Stellar mainnet in your browser.
You can rehearse a Soroban contract against live pools and balances without sending a transaction to mainnet.

**[Open Stuntnet](https://0xarkstar.github.io/stuntnet/)**. No install, no wallet.

https://github.com/user-attachments/assets/fcbe0174-7356-4b1d-9c2c-47f79a1c0ebd

88 seconds, no sound. If it does not play, [download the film](https://github.com/0xarkstar/stuntnet/releases/download/film/stuntnet.mp4).

## Why rehearse?

This is for developers whose contracts call pools, tokens or lending contracts they did not write.
Testnet has its own contracts and balances. It has none of mainnet's pool state.
Your contract may never encounter the real pool or its price impact until it runs on mainnet.

* **Comet, 25 Aug 2026.** A BLND:USDC pool accepted USDC for USDC.
  Its books diverged from its balance. The [net loss was 717,518.92 USDC](https://github.com/Stellar-Light/stellarlight/pull/2016).
  Stuntnet reproduces the accounting bug with v1.0.0 and runs the same call against [the v1.1.0 fix](https://github.com/CometDEX/comet-contracts-v1/pull/12).
* **YieldBlox, 22 Feb 2026.** [BlockSec reports over $10 million in losses](https://blocksec.com/blog/yieldblox-dao-incident-on-stellar-oracle-misconfiguration-enabled-a-10m-drain).
  This is background. Stuntnet cannot replay it because the price was moved on Stellar's classic order book.

“Be able to recreate a state from mainnet.” That is the request in [Stellar Quickstart issue #625](https://github.com/stellar/quickstart/issues/625).
It also describes choosing a block or syncing continuously. Stuntnet reads current entries as needed.

## Try it

1. Choose **Make the same swap**. The page swaps 101,000 USDC for USDC on a fresh pool that runs Comet's old code.
   The pool's records end up 101,000 USDC below its balance. That is one swap. The incident's total loss was larger.
   Choose **Try the fixed code**. It returns `ErrSameToken` and the balances still match.

![Comet's old code after the swap: the pool's records and its actual balance are 101,000 USDC apart](docs/comet.png)

2. Choose **Workbench**, then **Try our sample contract**.
   The [sample](examples/floor_swap/src/lib.rs) sets a floor using a live quote.
   Press **Run call** to sell 5,000 USDC, then **Retry with 100 USDC**.
   Look for `BelowFloor` on the larger sale and balance changes on the smaller one. Results depend on liquidity.
3. Drop a Soroban WASM file or paste a [mainnet contract ID](docs/contracts.md).
   Pick a function, fill in its values and press **Run call**. Open **Act as** to call as another account.
   Inspect the result, events and balances beside mainnet's own.
   Use **Undo last change**, **Reset copy** or **Share this copy**. Open the link in another tab or drop the saved file.
4. **Make me a whale** on the start screen sells a large holder's USDC into a small Soroswap pool. **Undo it** puts the price back.
5. To use a script or the Stellar CLI, run `npm start -w rpc` and follow the [local RPC example](docs/rpc.md).

![Sample sale through Soroswap with a floor price and balance changes](docs/workbench.png)

## Run locally

Use Node.js 22.12 or later and npm. From a clean clone run

```sh
npm ci && npm run demo
```

Open the printed local URL. The demo builds the page using the bundled host and sample WASM.
Public Stellar RPC must be reachable. No wallet or configuration is needed.

Run these checks from the root. The engine check needs [Rust 1.94.1](docs/dependencies.md).
On the first run, `core-test`, `rpc-test` and `accuracy` download contract code by hash from public Stellar RPC and cache it in `target/contracts/`.
The browser check uses Chromium and reads live state.
For the offline workbench checks, run `npm run render -w web -- --offline` after building and installing Chromium.
Pages waits for the offline checks. The recorded and live checks that use public Stellar RPC report separately.

```sh
npm run engine-test
npm run core-test && npm run core-typecheck && npm run rpc-test
npm run accuracy
npm run web-test && npm run web-typecheck && npm run web-build
npx playwright install chromium
npm run web-render
```

CI also runs `npm run example-test` to rebuild the sample, compare it byte for byte with the bundled WASM and run its Rust tests.
To run it locally, use Rust 1.94.1 with the `wasm32v1-none` target and Stellar CLI 30.1.0.

## Testnet run

On the sample, choose **Deploy to testnet**. Review the translated addresses before pressing **Deploy**.
The page funds a temporary account, publishes the WASM and calls `quote` on public testnet.
In this run, `quote(1000000000)` returned `86016869`. Testnet resets can remove these records.

| Record | Testnet explorer |
| --- | --- |
| Contract | [`CATVKLZVIYYXPVM3C4XWQCRZFJJQFAF4KVKAW2ABF6QHPXDDFH5TZ5IR`](https://stellar.expert/explorer/testnet/contract/CATVKLZVIYYXPVM3C4XWQCRZFJJQFAF4KVKAW2ABF6QHPXDDFH5TZ5IR) |
| Upload | [`ee2425ee90fe78464263761d19eba6b12941d04e69eafee10b9cd324d0538c9a`](https://stellar.expert/explorer/testnet/tx/ee2425ee90fe78464263761d19eba6b12941d04e69eafee10b9cd324d0538c9a) |
| Create | [`6754f8940096e77353da899179f91b1001821d9571cd8568f015f1e74c47e3c4`](https://stellar.expert/explorer/testnet/tx/6754f8940096e77353da899179f91b1001821d9571cd8568f015f1e74c47e3c4) |
| Quote | [`d5362b770caf608d0fe6a27093cdc22618ae748c197201a414f0c09a5928ef7f`](https://stellar.expert/explorer/testnet/tx/d5362b770caf608d0fe6a27093cdc22618ae748c197201a414f0c09a5928ef7f) |

## How it works

```text
Browser form -> Web Worker -> Soroban host (WASI)
                     |             |
              read missing keys    keep writes in this tab
                     v             v
              Stellar RPC       session + undo history
```

The host runs contract code locally. Each call sees the changes from earlier successful calls.
In a [replay of 50 mainnet transactions](docs/accuracy.md), all 50 return values and all 419 final ledger keys matched the transaction metadata.

## What the copy represents

* **Real.** The whale balance, pool state and contract code come from mainnet. Newly read keys can come from different ledgers.
* **Staged.** You choose the caller. The Comet example seeds new pools with pre-incident reserves and tests one swap. It does not reconstruct the full loss.
* **Missing.** A successful call cannot prove a signer would approve it. Fees, transaction admission and classic operations are outside the [session](docs/limits.md).

## Responsible use

Never enter a secret key. RPC providers see requested keys. Anyone with a shared copy can read and change it, including uploaded code.
Keep sensitive work private. Report bugs privately to the contract team before sharing a reproduction.

## Earlier work

* [lobotomoe/soroban-fork](https://github.com/lobotomoe/soroban-fork) loads ledger entries on demand for Rust tests and has a JSON-RPC server mode.
* [roman-karpovich/kanatoko](https://github.com/roman-karpovich/kanatoko) captures a Rust scenario at one ledger for offline replay.
* [Stellar's fork-testing guide](https://developers.stellar.org/docs/build/guides/testing/fork-testing) shows how to test with mainnet snapshots.
* [Anvil](https://getfoundry.sh/anvil/) forks Ethereum locally. [Tenderly](https://docs.tenderly.co/virtual-environments/overview) hosts private forks with state controls.

Stuntnet puts the Soroban host, contract forms and shareable session in a browser tab.
The optional local server starts its own fresh copy for scripts and the Stellar CLI.

## License

Stuntnet uses the [Apache License 2.0](LICENSE). [Dependencies](docs/dependencies.md) retain their own licenses.
