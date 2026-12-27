# Dependencies and prior work

The project uses [Apache-2.0](../LICENSE). Dependencies retain their own
licenses. The lockfiles pin the versions used by the checks.

| Component | License |
| --- | --- |
| soroban-env-host 30.0.1, stellar-xdr 30.0.0 | Apache-2.0 |
| base64 0.22.1, serde_json 1.0.157 | MIT or Apache-2.0 |
| @stellar/stellar-sdk 17.5.0 | Apache-2.0, with MIT notices for included base58 code |
| @modelcontextprotocol/sdk 1.32.3, zod 4.6.7 | MIT |
| TypeScript | Apache-2.0 |
| @types/node, esbuild, tsx, Vitest | MIT |

The WASI module is compiled from [engine](../engine). With Rust 1.94.1,
run `sh engine/build.sh` to regenerate it or `npm run engine-test` to
rebuild, compare bytes and run native tests. The script downloads a
checksum-verified WASI standard library into the build directory if the
target is missing. The small add contract in `core/test/add.wasm` is the
Apache-2.0 [host test fixture](https://github.com/stellar/rs-soroban-env/blob/v30.0.1/soroban-env-host/src/test/hostile_inputs/example_add_i32.wasm).
The replay fixtures include public ledger data and existing transaction
signatures. Tests [fetch third-party contract code by hash](accuracy.md#getting-the-contract-code).
The project license does not relicense those contracts.

The [npm lockfile](../package-lock.json) lists transitive package licenses,
including ISC, BSD-3-Clause and MPL-2.0. For the Rust graph, run
`nice -n 10 cargo metadata --locked --format-version 1 --filter-platform wasm32-wasip1`
in `engine` and inspect each package's license and manifest. Besides MIT and
Apache-2.0, this graph includes the BSD-3-Clause licenses of curve25519-dalek,
ed25519-dalek and subtle, the LLVM exception for wasmparser and
wasmparser-nostd, and Unicode-3.0 for unicode-ident. Distribute
[THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES) with `engine/stuntnet.wasm`.
Run `python3 engine/notices.py` from the repository root with Python 3.9+
and the Rust 1.94.1 documentation installed. The script reads the locked
dependency graph for all targets and local license files. It uses curl to fetch
missing workspace licenses and WASI libc notices at pinned revisions.

Two earlier projects informed this implementation.

- [soroban-fork](https://github.com/lobotomoe/soroban-fork) demonstrated cached ledger reads and cross-DEX examples.
- [kanatoko](https://github.com/roman-karpovich/kanatoko) demonstrated checkpointing and restoring execution state.
