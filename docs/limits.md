# Session semantics and limits

Stuntnet runs Soroban host functions against a local copy of the keys a session
has read. Calls never go to a transaction submission endpoint. Public RPC
providers can see requested keys, including addresses and hashes of code.

## Using the session

Use Node 22.12 or later and `npm ci` at the repository root. The private
workspace exports TypeScript. Run scripts with `node --import tsx` or use a
browser bundler that handles `new URL(..., import.meta.url)` for WASM assets.

```ts
import { createSession, importWorld, xlm } from '@stuntnet/core'

const session = await createSession()
const as = 'GDPKM5P4633CMSVDTPQAS327D5UBSMHLE3STM7J6S5F3SPADB5DLXSQX'
const functions = await session.spec(xlm)
const input = { contract: xlm, fn: 'balance', args: [as], as }
const preview = await session.preview(input)
if (preview.ok) await session.call(input)

const contract = await session.deploy({ wasm, as }) // wasm is a Uint8Array
const saved = await session.exportWorld()
const reopened = await importWorld(saved)
```

Pass positional or named arguments. The SDK converts native values from
the WASM spec. Use bigint for large integers. Explicit ScVals can bypass
conversion, including for a contract without a published spec. Built-in
Stellar Asset Contracts (SACs) use a local interface description. Some
methods depend on the asset and its administrator. External-reference
executables need explicit ScVals. Deployment invokes the constructor
atomically using a fresh random salt and the selected network ID.

A failed contract call returns `ok: false` and the original host error.
For calls and constructor failures, the first `error` diagnostic with the
returned contract code identifies `errorContract`, which can be a nested
callee. `errorName` is set only when the code matches exactly one case in
that contract's cached spec. A host failure during deployment throws a `DeploymentError`
with the same fields. Without an identified contract both fields
are undefined. Preview and failed calls can
warm the read cache. Only successful calls commit. Events include decoded
topics and data alongside XDR. Authorizations and diagnostics are base64
XDR. `reads` counts the final footprint, including writable keys. `ms`
includes discovery and network time. CPU and memory are host budget units
for the final invocation. Calls run synchronously inside each WASM instance.
Use a Worker for long-running browser sessions.

## Ledger, state and time

- Opening a new copy makes three parallel reads. One `getHealth` reply
  supplies the ledger number and close time. `getNetwork` supplies the
  protocol version and must match the selected network's passphrase.
  `getLedgerEntries` supplies TTL settings, transaction CPU and memory
  limits, and both host cost tables.
- New copies assume a base reserve of 5,000,000 stroops (0.5 XLM).
  Validators can change this network parameter by vote. If older servers
  omit the close time and no complete health reply is available, the copy
  uses `getLatestLedger` for the ledger number, close time and header
  reserve. Saved copies keep their recorded reserve.
- Public endpoints serve current state. Keys first discovered later can
  be newer than the pinned ledger. The session caches absence, values and
  TTLs. Each read has a six-second deadline. On network failure, timeout,
  HTTP 403, 429 or 5xx, a JSON-RPC error or an invalid reply, it tries a
  second provider if configured. Only the first two URLs are used.
  When opening a new copy, a second custom provider that supplies data
  gets its own passphrase check. If all attempts fail, the
  operation rejects with an error named `RpcUnavailable`, including during
  a call or preview.
- Discovery treats unknown keys as absent temporarily and discards the
  speculative result. Newly discovered keys are read together again in
  batches of up to 200. Previously cached keys remain stable.
  The page shares pending reads and replies up to five seconds old across
  copies. If a batch spans ledgers it reads that batch again. Discovery’s
  joint read and the mainnet comparison always go to the network.
- `readLedgers` maps each base64 LedgerKey in the final call footprint to
  the RPC ledger that supplied its value or absence. A local write or
  deletion reads as `null`. This excludes speculative reads. Results list
  the source ledger numbers of cached entries in `ledgers`. `mixed` means
  the cache spans multiple source ledgers. The pinned ledger can differ
  even if all entries came from a single batch.
- `advance(seconds)` adds whole seconds and rounds up to one ledger per
  five seconds. Deadlines, time-dependent contract logic and TTL expiration
  see the new clock. No intervening transactions, oracle updates, fees or
  interest payments run automatically. Expired temporary state disappears
  on access. Restoration needs the original persistent data in the cache
  or from a provider. Unavailable archival data cannot be reconstructed.
- Await operations before calling `advance`, `undo` or `reset`. Undo removes
  one committed history item. Reset returns to the initial clock and drops
  writes and overrides while retaining cached reads. Create a new session
  to refresh the ledger and cache.

## Authorization, balances and replay

Recording mode collects required authorizations. It lets callers explore
outcomes without keys and cannot show that a signer or contract wallet
would approve them. A G address is the host source. Soroban requires an
account source, so a C address uses a neutral account source. Supply the
contract address in the arguments that require authorization. Deployment
uses the actual G or C deployer. The host does not simulate an outer
contract call frame for a C address. Interactive calls derive a PRNG
seed from the network ID and the number of saved steps. Previewing a call
keeps the same seed for the next call. Undoing a step or reopening a world
restores the seed for that point in history. The [offline comparison](accuracy.md)
uses historical seeds and auth.

`balance(asset, address)` calls the token contract. Asset IDs are contract
addresses, with `XLM` and `native` accepted for native currency. Amounts are
integers in base units. `changes` recognizes accounts, trustlines and
SAC-style Balance storage. Custom token layouts may require inspecting
the entry XDR or calling the contract directly.

`setBalance` overrides SAC state and records an override in history. It can
create an account, trustline or contract balance. It clears offer liabilities
on the affected classic balance, raises a trustline limit when necessary
and rejects XLM amounts below reserve. It does not update offers, reconcile
supply or adjust account subentry counts for new trustlines. Transaction
validity and fees are outside the host call. See [local RPC](rpc.md).

## Sharing

Export stores the original ledger context, reads, deletions, TTLs, local
uploads, call return values and undo history in gzip and base64url.
Import checks network code by hash. The browser can reuse matching Wasm
bundled with the sample. Other code is fetched by hash. Import retains
the original metadata and TTL and fails if the code is unavailable.
Sessions created with
network budgets reload the limits and cost tables from RPC on import,
even for local code. A shared string cannot set arbitrary execution costs.
Legacy snapshots without budget settings use host defaults. New reads still use
current RPC state. Pass custom RPC URLs separately when reopening.

Two consecutive Soroswap USDC to XLM calls produced 3,355 characters in
the recorded test world and 3,655 in a live browser run. Size depends on
state and uploads. A URL may exceed browser or proxy limits. Uncompressed
JSON and reloaded code each have a 16 MiB import budget. Shared data is
readable and editable by anyone with the string. Validation checks format,
key consistency and code hashes. It cannot prove anyone's balances or the
origin of the snapshot. Opening a shared copy displays stored call results
without rerunning the calls. Those results are unverified.
