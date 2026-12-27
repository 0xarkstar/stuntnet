# Replaying mainnet calls

After `npm ci`, run `npm run accuracy` from the repository root. The check
reads the recorded transactions, headers and state from both fixtures in
`accuracy/`. It runs the bundled WASI host locally. It fails on a missing input,
a host error, a different return value or any missing, extra or different write.

The main fixture covers **50 successful calls to 30 contracts** from ledgers
66,201,990–66,202,007. Selection favored distinct contracts and included at
most four calls per contract. All 50 return values and all 50 sets of changes
matched in the recorded run. There were 27 non-void returns and 419 final
keys across operations, including 73 time-to-live (TTL) keys.

## Getting the contract code

The recorded entries keep the hashes, cost inputs and TTLs. We removed
the WASM bytes because a public ledger read gives no proof of permission
to redistribute them. We found 41 nonempty contract code entries in
`accuracy/mainnet.json.br`, eight in `accuracy/budget.json.br` and two each
in `core/test/swap.json.gz` and `web/test/state.json.gz`.

Run `npm run accuracy` and `npm run core-test` to download the missing code.
The [fixture loader](../core/test/code.ts) calls `getLedgerEntries` on public
mainnet RPC by hash. It checks SHA-256 against the recorded key and caches
the bytes in ignored `target/contracts/<sha256>.wasm`. These four fixtures
share 44 distinct hashes. Keep the cache to rerun the recorded checks offline.
The browser render check also reads Comet and live state.

If a provider no longer serves a hash, supply the exact WASM from a prior
cache or an archive at that path. Missing or mismatched code fails the run.
Newer contract versions cannot stand in for those inputs.

## What gets compared

For each operation, the reference is its transaction metadata. We compare the
return ScVal as XDR and the complete map of keys to final LedgerEntry XDR or
deletion. A restore followed by an update counts once. The adapter sets
the last-modified ledger as Core would, represents host TTL deltas as TTL
entries and infers the corresponding TTL deletion when a live entry is
deleted. An absent key that stays absent contributes no write.

Recording mode can read a key that the signed transaction declares writable
without changing its value. The enforcing host emits the preloaded value for
that writable key. We start with the declared writable before-images and
apply the recorded writes and deletions over them, without consulting the
expected final values. This mattered for two unchanged price entries in
ledger 66,202,263. The sample across 66,202,262–66,202,264 then matched all
50 returns and 640 final keys.

## Reconstructing the inputs

1. Check the public transaction hash, unwrap any fee bump and extract the
   operation source, host function, original authorizations and footprint.
   The replay enforces those authorizations. It creates no signatures.
2. Read the ledger sequence, close time, protocol and base reserve from the
   header. For the transaction PRNG seed, hash the transaction-set hash
   followed by the zero-based application index as an unsigned 64-bit
   big-endian integer. Archival settings come from the sampled network.
3. Start with RPC entries for the footprint. Substitute the operation's
   before-images, mark creations absent and supply restored data with an
   expired TTL to trigger host restoration.
4. Read-only values can change before collection. Two account inputs came
   from pre-operation transaction changes. For 15 contract data or trustline
   inputs we used the state immediately before their next change, scanning
   later operations in application order. The fixture retains these inputs
   by transaction hash.

## Fresh samples and limits

`npm run accuracy:fresh` reads three recent mainnet ledgers, takes up to
50 successful contract calls across the parallel transaction sets, and
prefers distinct contracts. It batches state reads and looks for later
changes to recover read-only values. It reports mismatches with transaction
hashes and leaves the fixture untouched. It opens a [session](limits.md)
with `getHealth`, `getNetwork` and `getLedgerEntries` (with a
`getLatestLedger` fallback for older servers). It reads the actual header
of each sampled ledger via `getLedgers`. Results depend on available history,
provider limits and the contracts selected.

### Recording budget regression

Transaction `f216327f4a936f3150dba6a24bfa980222db50a9ebd95bafbaecd8dea60ea29f`
in ledger 66,202,193 returned `Error(Budget, ExceededLimit)` in native and
WASI recording mode. The native host reported 19,043,347 execution
instructions at failure. Its separate shadow budget for recording and
diagnostics had reached 100,224,116 instructions, over the default
100,000,000. Keeping the network cost tables and memory limit fixed and
changing the CPU limit from 100,000,000 to the network's 400,000,000 let
the call finish with 128,852,482 shadow instructions.

`accuracy/budget.json.br` retains that call and the network settings.
The regression compares its return value and all 38 final keys. Both
recorded samples use the same transaction limits and CPU and memory cost
tables, last modified before the sampled calls. Fresh samples read those
settings with the archival settings.

A missing historical entry or its original TTL can remain unknown. The
check covers execution given the reconstructed inputs. It excludes fees,
sequence processing, transaction admission, event equality and failed
mainnet transactions. Interactive sessions discover keys against current
state and record required authorizations, so their inputs can differ.
