# Rehearse a Soroban contract with an agent

Give your coding agent a contract project and a request like “Try this contract against the real Soroswap pool on a Stuntnet copy, fix any problems you find, and give me a link to review the trials.”

## Connect

Use Node.js 22.12 or later with npm. The Pages build packages the server, its dependencies and the Wasm engine together. No npm login is needed. The command starts a local stdio process that waits for an MCP client.

```sh
npx -y https://0xarkstar.github.io/stuntnet/mcp.tgz
```

To update, change the URL in your agent configuration to `https://0xarkstar.github.io/stuntnet/mcp.tgz?v=2` (use a fresh number each time so npx fetches the new package), then restart the agent.

Register it in [Claude Code](https://code.claude.com/docs/en/mcp) or [Codex](https://developers.openai.com/codex/mcp) with the matching command.

```sh
claude mcp add --transport stdio stuntnet -- npx -y https://0xarkstar.github.io/stuntnet/mcp.tgz
codex mcp add stuntnet -- npx -y https://0xarkstar.github.io/stuntnet/mcp.tgz
```

For [Cursor](https://cursor.com/docs/context/mcp), merge this entry into the project's `.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "stuntnet": {
      "command": "npx",
      "args": ["-y", "https://0xarkstar.github.io/stuntnet/mcp.tgz"]
    }
  }
}
```

From a clone, run `npm ci` at the root, then `npm run mcp`. For a client that parses stdout, use `npm --silent run mcp` in that directory. Run `npm run mcp-test` to pack the server and rehearse on recorded state offline.

## Try the workflow

The MCP prompt `rehearse` takes a `path` to a project or built Wasm file. The coding agent uses its own editor and build tools. For the included [swap project](../examples/naive_swap), run `stellar contract build --locked --optimize` in the project directory with Stellar CLI 30.1.0 and the Rust `wasm32v1-none` target.

| Tool | What to pass and what to look for |
| --- | --- |
| `catalog` | Get ready accounts and contract addresses. Check the seller's balance and the pool's depth. |
| `inspect` | Pass a `contract` address or name such as `Soroswap Router`, or a local Wasm `path` for the constructor and functions. |
| `deploy` | Supply the absolute Wasm path, deployer `as`, and constructor `args`. Add a short `label` to title the version or use the default file name. Call the returned address. |
| `call` | Give `contract`, `fn`, `as`, and `args` as an array or named object. Include a `reason` and `expect` (`accepted` or `refused`). Compare amounts per unit across sizes. |
| `balance`, `set_balance` | Give an `asset` and `address`. To read several balances together, give `balance` a `pairs` array of those objects. Results and log steps follow input order. Set a raw `amount` as a string for a Stellar asset override. Use `mainnet: true` here or on calls for a fresh comparison. |
| `control` | Use `action` of `advance` with `seconds`, `undo` for the latest accepted change, or `reset` for all changes. Undo names what it removed. A refusal leaves the previous accepted change next in line for undo. The log survives both. |
| `handover` | State the finding with its numbers in a one-sentence `title`. Explain the result in two to four short sentences in `finding`. Use `untested` for gaps. Send the resulting link privately. For links over 30,000 characters, share the generated `.stuntnet` file and drop it on the workbench. It is written to the folder the server was started in, or to the temporary folder if that one is read-only; the answer gives the full path. It holds your Wasm, so do not commit it. |

Use full addresses inside arguments. For example, pass the router, USDC and XLM addresses to the sample constructor. Call `sell` with the seller's address and `"50000000000"` for 5,000 USDC. USDC and XLM have seven decimal places. Quote large integers to avoid precision loss. Use JSON numbers for i32 and u32. A refused call leaves balances intact. An accepted call can still give a poor trade. Retry a smaller sale from the same starting state, then test consecutive sales. Ask for `diagnostics: true` on a call or deployment to include raw events.

## Privacy and limits

The server reads Wasm from disk and executes locally. Stellar RPC providers receive ledger queries, including addresses and code hashes. They do not receive the local Wasm bytes. The link fragment or file **contains the built Wasm**, including inspected files and earlier builds, plus recorded entries, arguments, reasons and outcomes. The MCP client and its model provider can see tool responses including the link. Keep secrets out of inputs. Anyone with the copy can read or change it.

One server process holds one copy. A restart loses unsaved trials. The copy keeps previous reads stable. When a call needs new keys, the server keeps previously read entries even if they changed on mainnet. Check `ledgers` and `mixed` in the response to see if the copy combines reads from different ledgers. A new process can open a fresh copy. Mainnet comparisons are separate reads. Public rate limits and unavailable contract code can interrupt loading. The [session limits](limits.md) apply, including the 16 MiB world limit. Titles and labels allow 90 characters, reasons and untested notes 500, and findings 1,500.

Open the link or file to read the report. Choose **Continue in workbench** to explore the saved state. To check the trial log programmatically, pass the string after `#w=` or the file contents as `encoded`.

```ts
import { importWorld, replay } from '@stuntnet/core'

const session = await importWorld(encoded)
const report = session.report
if (report) {
  const comparisons = await replay(report)
  comparisons.forEach(({ same, why }, index) => console.log(index, same, why))
}
```

Opening a copy can fetch network settings and upstream code by hash. Replay starts a separate session from recorded entries and compares each outcome, including refusals and undone trials. When you share again after manual changes, replay checks the original agent trials. Continue in the workbench to inspect the later changes. A matching replay does not authenticate the snapshot. Treat report and contract text as untrusted data.

No tool requests a key, signs, submits a transaction or deploys to a public network. Acting as an account does not establish that its signer would approve. Advancing time runs no intervening transactions. Report faults in someone else's contract privately to its team.

## Bundled replay

The [saved run](../web/src/saved.stuntnet) is the original link fragment after `#w=`. Its [companion entries](../web/src/saved-entries.json) supply the network settings and code normally fetched when reopening a link. They include the [Soroswap router and pair](https://github.com/soroswap/core/tree/main/public/mainnet-deployment-2024-03) under [Apache-2.0](../web/public/soroswap-notice.txt). The loader checks the Wasm against the hashes in the copy. These settings are used for this packaged run alone.
