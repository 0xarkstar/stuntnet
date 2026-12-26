# Stuntnet
A private, writable copy of Stellar mainnet that runs in the browser: call real contracts on real state as any account, keep the changes, deploy your own contract onto it. Mainnet access is read-only.
- Tier: prototype. The Pages workflow publishes `web/dist` at `/stuntnet/` on pushes to `main` when GitHub Pages is enabled for Actions.
- `engine/` Rust host compiled to WASI (soroban-env-host 30.0.1). `core/` TypeScript session, state reading, sharing. `rpc/` local JSON-RPC server. `web/` page. `docs/` accuracy and limits.
- Never sign for or send anything to mainnet. Testnet keys are created at run time and never stored in the repository.
- Checks: `.agents/checks.json`.
