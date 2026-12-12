# Trickle

Trickle turns a token-vesting schedule into a tradable NFT: lock tokens once, and a receipt token is minted that vests the lock linearly to whoever holds it. Send the receipt and you send the unclaimed future of the stream — no custom contract, no re-signing, just a normal wallet-to-wallet (or marketplace) transfer. Built for projects paying contributors or investors over time who also want those positions liquid: payroll streams, vesting grants, launchpad allocations.

## Try it in 3 minutes

1. `cd frontend && cp .env.example .env` — the default (Koios, no API key) works out of the box; add `VITE_KOIOS_API_KEY` only if you have one and want a higher rate limit.
2. `just frontend` from the repo root, then open the printed `localhost` URL.
3. Install a CIP-30 wallet extension (e.g. [Eternl](https://eternl.io) or [Nami](https://namiwallet.io)), switch it to **Preprod**, and fund it from the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). Connect it in the top-right corner.
4. On the **Create** tab, click **Upload CSV** and pick [`demo/demo.csv`](demo/demo.csv) — see [`demo/README.md`](demo/README.md) for how to point it at a wallet you actually hold — then **Create streams**.
5. Open the second wallet that now holds a receipt, connect it instead, and claim what's vested so far from the **Claim** tab. Check **My streams** from the first wallet to watch the position you created.

## Architecture

```
trickle/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents (CLAUDE.md imports it)
├── on-chain/                   # Aiken
├── off-chain/                  # MeshJS (TypeScript)
├── devnet/                     # Yaci DevKit (TypeScript)
├── blueprint/                  # CIP-57 Plutus blueprint (drop or build plutus.json here)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

## Quick Start

```bash
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Build the blueprint, then run every component's tests in order
just clean    # Remove build artifacts
```

## Development

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not every component has one (it's optional), so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection details into `.env` and the off-chain component connects to it automatically; with no local devnet it falls back to Demeter's Blockfrost-compatible API (needs `DEMETER_API_KEY`). You never wire this by hand — it follows the presence of `INDEXER_URL` in `.env`.

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

## Off-chain: MeshJS

The `off-chain/` directory contains the transaction building and submission logic written in TypeScript.

```bash
just build-off-chain
just test-off-chain
```

## Devnet: Yaci DevKit

The `devnet/` directory runs a local throwaway chain via Yaci DevKit. `just test-integration` spins it up, runs an integration smoke test, and tears it down; `just -f devnet/Justfile dev` starts a persistent devnet that off-chain components connect to automatically (via `.env`).

```bash
just test-integration
```

## Network

The active network is controlled by a single variable — `CARDANO_NETWORK` in [`.env`](.env) — which every component reads at runtime. This project is generated for **preview**:

```bash
CARDANO_NETWORK=preview
```
To target a different network, edit that one line to `preview`, `preprod`, or `mainnet` and re-run your component's `just` task. Public networks also require a [Demeter](https://demeter.run) API key for that network (`DEMETER_API_KEY`) — set it alongside `CARDANO_NETWORK` in `.env`.
