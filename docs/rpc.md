# Local RPC

Run `npm start -w rpc` from the repository root after `npm ci`. The server
starts its own fresh copy of mainnet for scripts and the Stellar CLI.
Changes in a browser tab stay in that tab. It listens on
`http://127.0.0.1:8545`. To change the port, append `-- --port 8546`.
Only loopback hosts and local browser origins are accepted. Every client
shares the same in-memory session. Any local process can change or reset it.

Use the passphrase returned by `getNetwork`, currently `Stuntnet Local Network`.
Contract IDs for new deployments use that network. Existing mainnet contracts
keep their addresses. For example, with the JavaScript SDK 17.5.0, fund a
disposable account and read its native balance with a submitted call.

```js
import {
  Address, Contract, Keypair, TransactionBuilder, rpc, scValToNative
} from '@stellar/stellar-sdk'

const url = 'http://127.0.0.1:8545'
const client = new rpc.Server(url, { allowHttp: true })
const { passphrase } = await client.getNetwork()
if (passphrase !== 'Stuntnet Local Network') throw Error('Unexpected network')
const key = Keypair.random()
const address = key.publicKey()
const response = await fetch(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'stuntnet_setBalance',
    params: { address, amount: '1000000000' }
  })
})
if (!(await response.json()).result) throw Error('Could not fund local account')
const xlm = new Contract('CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA')
const source = await client.getAccount(address)
const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: passphrase })
  .addOperation(xlm.call('balance', new Address(address).toScVal()))
  .setTimeout(0).build()
const prepared = await client.prepareTransaction(tx)
prepared.sign(key)
const sent = await client.sendTransaction(prepared)
const result = await client.getTransaction(sent.hash)
if (result.status === 'SUCCESS') console.log(scValToNative(result.returnValue))
```

## Methods

| JSON-RPC method | Behaviour |
| --- | --- |
| `getHealth`, `getNetwork`, `getLatestLedger` | Session status and clock. `getHealth` includes `latestLedgerCloseTime` in Unix seconds as a string. Ledger headers are synthetic with empty consensus and transaction metadata. |
| `getLedgerEntries` | Reads local and cached state, fetching unknown keys. Expired entries are omitted. |
| `simulateTransaction` | Executes without committing and returns the footprint, diagnostics, recorded authorizations and result. |
| `sendTransaction` | Applies a successful invocation once, returning `PENDING`. A repeated hash returns `DUPLICATE`. Errors return immediately. |
| `getTransaction` | Returns `SUCCESS` immediately after a successful send. Receipts contain the result and events. Ledger change lists are empty. |
| `getEvents` | Local contract and system events, with contract, type and topic filters, ledger range and cursor pagination. |
| `stuntnet_setBalance` | `{ address, amount, asset? }`. Use a decimal integer string in base units. Defaults to XLM and creates a missing G account for XLM. |
| `stuntnet_impersonate` | `{ address }`. Overrides the host caller for subsequent requests. Pass `null` as the address to clear it. |
| `stuntnet_advance` | `{ seconds }`. Moves the clock and ledger forward. |
| `stuntnet_reset` | Clears changes, transactions, events and impersonation, retaining the session's pinned reads. |

Use named parameters and base64 XDR. A v1 transaction can contain one
contract invocation, upload, deployment, footprint TTL extension or restore.
The local simulator records authorization requirements and accepts unsigned
envelopes. When supplied, signatures must verify against the transaction
source under the local passphrase. Mainnet signatures, fee bumps, multisig
and classic operations are unsupported. Fees are zero. The server reports
the most recently submitted sequence for each source without enforcing
sequence numbers, time bounds or resource fees.

## CLI check

Stellar CLI 30.1.0 uploaded and deployed `core/test/add.wasm` and returned
`5` on invocation. Use a temporary local-only account, pre-funded through
`stuntnet_setBalance`, as the CLI source for both commands. Replace
`CONTRACT_ID` with the address printed by the first command.

```sh
stellar contract deploy --no-cache --rpc-url http://127.0.0.1:8545 \
  --network-passphrase 'Stuntnet Local Network' --wasm core/test/add.wasm
stellar contract invoke --no-cache --rpc-url http://127.0.0.1:8545 \
  --network-passphrase 'Stuntnet Local Network' --id CONTRACT_ID \
  --send=yes -- add --a 2 --b 3
```

Run `npm run rpc-test` for SDK coverage. On the first run, the fixtures
fetch contract code by hash from public Stellar RPC and cache it in
`target/contracts/`.
