# Stuntnet

https://github.com/user-attachments/assets/a9b199b5-60a0-4d2c-888e-3e5093f4447e

90 seconds, no sound. If it does not play, [download the film](https://github.com/0xarkstar/stuntnet/releases/download/film/stuntnet.mp4).

Your coding agent builds your Soroban contract and tries it against real pools and balances on a private, writable copy of Stellar mainnet.
It can change the code, deploy the new version on the copy and repeat the calls.
It sends you a link to [review the results in your browser](https://0xarkstar.github.io/stuntnet/) and check every step yourself.

## Connect your agent

For Claude Code, run this in your project folder with Node.js 22.12 or later and npm.

```sh
claude mcp add --transport stdio stuntnet -- npx -y https://0xarkstar.github.io/stuntnet/mcp.tgz
```

[Copy the command for Codex or the settings for Cursor](https://0xarkstar.github.io/stuntnet/#connect), or see the [MCP tools and local setup](docs/agents.md).

> Try this contract against the real Soroswap pool on a Stuntnet copy, fix any problems you find, and give me a link to review the trials.

## [See what an agent found](https://0xarkstar.github.io/stuntnet/#saved)

We wrote our [example swap contract](examples/naive_swap) without a minimum payout. Codex tested it on a private copy of Stellar mainnet, revised it and ran the trials again in 197 seconds.

Selling 1,000 USDC paid 47% less per USDC than selling 1. An order still went through after a one-hour wait.
With the changes, the contract refused the large sale at an 8,000 XLM minimum, rejected the hour-old order as expired and refused a USDC-to-USDC route at setup.

![The saved run, its two sale sizes and the agent connection commands](web/public/start.png)

Choose **Run all of it again**. The Soroban host in your browser starts with the saved reads and repeats the deployments, calls, clock changes and undos. The example includes its contract code and network settings, so you can disconnect after the page loads.
**Expected** means the agent predicted acceptance or refusal. **Same** means your replay reproduced the saved result. An unexpected result can match.

![The original and final versions side by side after the browser replayed all 64 steps](docs/report.png)

Open **All steps** for the arguments, balances, errors and replay differences.
Choose **Continue in workbench** to try the last version on the final copy. The testnet button opens a form where you can review the file's constructor arguments and translated addresses. Pressing **Deploy** there publishes the contract to public testnet with a temporary account.

## Why rehearse?

This is for developers whose contracts call pools, tokens or lending contracts they did not write.
Testnet has its own contracts and balances. It has none of mainnet's pool state.
Your contract may never encounter the real pool or its price impact until it runs on mainnet.

* **Comet, 25 Aug 2026.** A BLND:USDC pool accepted USDC for USDC.
  Its books diverged from its balance. The [net loss was 717,518.92 USDC](https://github.com/Stellar-Light/stellarlight/pull/2016).
  Stuntnet reproduces the accounting bug with v1.0.0 and runs the same call against [the v1.1.0 fix](https://github.com/CometDEX/comet-contracts-v1/pull/12).
* **YieldBlox, 22 Feb 2026.** [BlockSec reports over $10 million in losses](https://blocksec.com/blog/yieldblox-dao-incident-on-stellar-oracle-misconfiguration-enabled-a-10m-drain).
  This is background. Stuntnet cannot replay it because the price was moved on Stellar's classic order book.

## Try it by hand

* [Replay the August swap](https://0xarkstar.github.io/stuntnet/#swap). A fresh pool running Comet's old code swaps 101,000 USDC for USDC. Its records fall 101,000 USDC below its balance. **Try the fixed code** returns `ErrSameToken` and leaves the balances in agreement.
* Open the [workbench](https://0xarkstar.github.io/stuntnet/#workbench) and choose **Try our sample contract**. The [sample](examples/floor_swap/src/lib.rs) sets a floor using a live quote. Press **Run call** to sell 5,000 USDC, then **Retry with 100 USDC**. Look for `BelowFloor` on the larger sale and balance changes on the smaller one. Results depend on liquidity.
* Drop a Soroban Wasm file or paste a [mainnet contract ID](docs/contracts.md). Pick a function and use **Act as** to choose a caller. Inspect results, events and balances beside mainnet's own. Undo changes, reset the copy or share it. Long copies become `.stuntnet` files you can drop on the workbench.

![A sample Soroswap sale with a price floor and balance changes](docs/workbench.png)

## Local RPC and browser

Run `npm ci` from the repository root, then `npm start -w rpc` for a fresh copy at `http://127.0.0.1:8545`. Follow the [local RPC example](docs/rpc.md) to use it from a script or the Stellar CLI. The browser and the agent each have their own session.

For the browser, run `npm run demo` and open the printed URL. Live state requires public Stellar RPC. No wallet is needed.

## Accuracy

In a [replay of 50 mainnet transactions](docs/accuracy.md), all 50 return values and all 419 final ledger keys matched the transaction metadata.

The [engine check](docs/dependencies.md) needs Rust 1.94.1. Recorded checks fetch contract code by hash into `target/contracts/`. Pages runs the offline browser checks. The live browser check runs separately.

```sh
npm run engine-test
npm run core-test && npm run core-typecheck && npm run rpc-test
npm run mcp-test && npm run accuracy
npm run web-test && npm run web-typecheck && npm run web-build
npx playwright install chromium
npm run render -w web -- --offline
npm run web-render
```

## Limits and privacy

* Each accepted call changes the copy. Earlier reads stay fixed and new keys can come from later ledgers. Moving the clock runs no intervening transactions. A successful call cannot prove a signer would approve it. Fees, transaction admission and classic operations are outside the [session](docs/limits.md).
* The Comet example stages pre-incident reserves and tests one swap. It does not reconstruct the full loss.
* A shared link or file contains the Wasm, arguments, notes and ledger data. Anyone who has it can read and change it. Matching results cannot establish the snapshot's origin. Other shared copies may need public RPC to load network settings and code by hash.
* Never enter a secret key. RPC providers see requested keys. Nothing is sent for execution on mainnet. Report bugs privately to the contract team before sharing a reproduction.

## Earlier work

* [lobotomoe/soroban-fork](https://github.com/lobotomoe/soroban-fork) loads ledger entries on demand for Rust tests and has a JSON-RPC server mode.
* [roman-karpovich/kanatoko](https://github.com/roman-karpovich/kanatoko) captures a Rust scenario at one ledger for offline replay.
* [Stellar's fork-testing guide](https://developers.stellar.org/docs/build/guides/testing/fork-testing) shows how to test with mainnet snapshots.
* [Anvil](https://getfoundry.sh/anvil/) forks Ethereum locally. [Tenderly](https://docs.tenderly.co/virtual-environments/overview) hosts private forks with state controls.

## License

Stuntnet uses the [Apache License 2.0](LICENSE). [Dependencies](docs/dependencies.md) retain their own licenses.
