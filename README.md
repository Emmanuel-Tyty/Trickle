# Trickle

Trickle turns a token-vesting schedule into a tradable NFT. Lock tokens once, and a receipt token mints that vests the lock linearly to whoever holds it. Send the receipt and you send the unclaimed future of the stream — no custom contract, no re-signing, just a normal wallet transfer. Built for projects that pay contributors or investors over time and want those positions liquid: payroll streams, vesting grants, launchpad allocations.

Business case: [`BUSINESS.md`](BUSINESS.md).

## Try it in 3 minutes

1. `cd frontend && cp .env.example .env`, then set `VITE_BLOCKFROST_DEMETER_URL=https://cardano-preprod.blockfrost-m1.dmtr.host` and `VITE_BLOCKFROST_DEMETER_KEY=blockfrost16fl2tqymxgyk503nfe5`. This is a free Demeter port we're sharing for judges — preprod only, no money or registration involved. If it's rate-limited, claim your own at [demeter.run](https://demeter.run) (Cardano Preprod → Blockfrost).
2. `just frontend` from the repo root, then open the printed `localhost` URL.
3. Install a CIP-30 wallet (e.g. [Eternl](https://eternl.io) or [Nami](https://namiwallet.io)), switch it to **Preprod**, and fund it from the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). Connect it top-right.
4. On **Create**, click **Upload CSV** and pick [`demo/demo.csv`](demo/demo.csv) — see [`demo/README.md`](demo/README.md) to point it at a wallet you hold — then **Create streams**.
5. Connect the second wallet, which now holds a receipt, and claim what's vested from **Claim**. Check **My streams** from the first wallet to see the position you created.

## Deploy (Vercel)

`vercel.json` is ready for a one-click Vercel import. Keep the project's root directory at the repo root — the frontend depends on `../off-chain` via a `file:` link, so Vercel needs the whole repo checked out, not just `frontend/`.

- **Install**: `cd off-chain && npm install && cd ../frontend && npm install`
- **Build**: `cd off-chain && npm run build && cd ../frontend && npm run build`. Off-chain's build only reads the already-committed `blueprint/plutus.json`, so no Aiken toolchain is needed at deploy time.
- **Output directory**: `frontend/dist`
- **Environment variables**: same keys as `frontend/.env.example` — `VITE_PROVIDER`, `VITE_BLOCKFROST_DEMETER_URL`, `VITE_BLOCKFROST_DEMETER_KEY`, `VITE_NETWORK`

## Deployed on preprod

| | |
|---|---|
| Vesting script hash (`V`, library's, unmodified) | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` |
| Trickle script hash (`H`) / receipt policy id | `355918c7916ddbd17cad0e34a31644530119e9d943ac03e34f593393` |
| `Script(H)`'s stake credential registration | [`1954e85a4b6b141215ca993fb8571f9a87196fc8bdb017657adcc2f87a3d57c0`](https://preprod.cardanoscan.io/transaction/1954e85a4b6b141215ca993fb8571f9a87196fc8bdb017657adcc2f87a3d57c0) |
| Example stream address (one real `sid`) | `addr_test1zq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghv0q7ej26yqsvthgwx6quwzppzcssw0m6qk56waasn4artyq39t6cx` |

### A receipt's life, on real preprod transactions

1. **Lock 10 ADA, mint the receipt.** [`d901d35e...4f5`](https://preprod.cardanoscan.io/transaction/d901d35e8a129888f1a7524764c9bf2a6b454b3ae049dc2a6018ac954d347b0e) locks 10 ADA at the stream's own address and mints one receipt NFT to the sender's wallet, in the same transaction.
2. **Send the receipt to someone else.** [`fe20d95d...31de`](https://preprod.cardanoscan.io/transaction/fe20d95d32495ccae2568be57809512c33c36d5e1a02165d13a61bf6d63331de) — a plain wallet-to-wallet send, no Trickle-specific transaction involved. The new holder now has sole claim rights over the 10 ADA, still vesting at the original address.
3. **Claim from the new wallet.** Not yet done for this stream — the 10 ADA is still there, vesting, waiting for whoever holds the receipt to claim it. Try the **Claim** tab yourself.

A separate, earlier demo covers the full loop including a claim:

- Create: [`4c25e90fdffd7d04a138c407f98ab771f4b2c07b31d542a219d52081c7be03d0`](https://preprod.cardanoscan.io/transaction/4c25e90fdffd7d04a138c407f98ab771f4b2c07b31d542a219d52081c7be03d0)
- Claim (second wallet, independent of the creator): [`819b61336bde4f6121113e78744870e94723adf61cb45374710848dd06cfa7d6`](https://preprod.cardanoscan.io/transaction/819b61336bde4f6121113e78744870e94723adf61cb45374710848dd06cfa7d6)

No reference scripts are published yet. Every transaction attaches the Plutus script inline — the validator isn't large enough yet for a reference script to be worth the extra deployment step.

## How it works

```
          lock tokens                         hold the receipt                claim what's vested
Sender ───────────────────▶  Stream UTxO  ◀──────────────────────  Receipt (NFT)
          (createStreams)    (Script(V),                           moves freely —
                              stake = sid)                          wallet-to-wallet,
                                   │                                 marketplace, anything
                                   │ claim / recover
                                   ▼
                          whoever holds the receipt
                          right now gets what's vested
```

- **One receipt per stream.** `sid`, a 28-byte id, derives from a spent seed UTxO on both the Aiken and TypeScript sides, so it can never repeat. It becomes both the receipt's token name and the stream's own address, via its stake credential — the token name alone tells you where to look, no indexer needed.
- **Minting is gated.** Trickle's `mint` handler (`trickle.ak`) only lets a receipt mint alongside a correctly funded, well-formed stream output in the same transaction. Never a bare, unbacked token.
- **Claiming is gated by possession, not identity.** The library's vesting validator requires a zero-ada withdrawal from `Script(H)` to authorize a claim. Trickle's `withdraw` handler only allows that when the transaction's own inputs actually contain the matching receipt. Move the receipt and claim rights move with it — no allowlist, no re-signing by the original sender.
- **Authenticity is a reader problem, not a chain problem.** The library lets anyone send ada to a stream's address, so Trickle defines a stream's canonical state as the datum from the receipt's own mint transaction, read from chain data, never from metadata. Anything else at that address shows as "unverified" and is excluded from totals and claim buttons.

Full detail: [`spec/trickle.md`](spec/trickle.md).

## What's ours vs. the library

`input-output-hk/contracts-library-aiken`'s `vesting/linear` validator is used entirely unmodified — Trickle never forks or edits it. On top of it, Trickle adds:

- The `trickle.ak` multi-validator: a mint policy gating receipt creation to real, well-formed streams, and a withdraw-zero handler gating claims to whoever holds the receipt.
- The `sid` addressing scheme, deriving a stream's identity and address from a spent seed, shared byte-for-byte between Aiken and TypeScript and tested against shared vectors.
- Bulk stream creation (`createStreamsParts`): any number of streams, one shared seed, one transaction.
- The canonical-datum authenticity reader (spec §2.5) — the library has no concept of "which copy at this address is the real one," so this is Trickle's own logic.
- The entire frontend.

## Security notes

Threat model, invariants, limitations, and known unfixed issues: [`SECURITY.md`](SECURITY.md). Full detail in [`spec/trickle.md`](spec/trickle.md) §6–7.

## Tests

```bash
just test   # on-chain (aiken check) + off-chain unit tests + devnet e2e, in that order
```

- **On-chain** (`on-chain/`, `aiken check`): every mint/withdraw check (M1–M9, W1–W2) and the `sid` derivation, including the lookalike/double-satisfaction edge cases from spec §5.1.
- **Off-chain unit tests** (`off-chain/`, co-located `*.test.ts`): `sid` derivation parity with Aiken, datum encode/decode round-tripping against a real preprod datum, stream addressing, and every transaction builder.
- **Devnet e2e** (`just test-integration`, Yaci DevKit, short schedules): the full lifecycle on a live local chain — bulk create, multi-asset streams, partial and full claims, receipt transfer then claim by the new holder, recovery, and both lookalike cases from spec §2.5.
- Also verified against real preprod transactions, not just devnet: deployment, demo stream creation, and an end-to-end claim by a wallet independent of the creator (see the deployment table above).

**Max streams per `createStreams` transaction**: measured directly on a Yaci devnet, not guessed. Single-asset (ada-only) streams hit the transaction's execution-memory budget at 27 — 26 succeeds, 28 needs 17.3M of the 16.5M a tx may use. CPU steps aren't the binding constraint. The frontend batches in groups of 20 by default, leaving headroom for longer addresses and multi-asset rows, which cost more memory per stream than the plain case measured here.

## Team

Emmanuel Titi.

## Credits

Built with [cardano-init](https://github.com/input-output-hk/cardano-init), [`contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken) (the `vesting/linear` validator Trickle builds on, unmodified), [MeshJS](https://meshjs.dev), [Aiken](https://aiken-lang.org), and [Yaci DevKit](https://devkit.yaci.xyz).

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

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not every component has one, so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection details into `.env` and the off-chain component connects to it automatically. With no local devnet it falls back to Demeter's Blockfrost-compatible API (needs `DEMETER_API_KEY`). You never wire this by hand — it follows the presence of `INDEXER_URL` in `.env`.

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic, written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

## Off-chain: MeshJS

The `off-chain/` directory contains the transaction building and submission logic, written in TypeScript.

```bash
just build-off-chain
just test-off-chain
```

## Devnet: Yaci DevKit

The `devnet/` directory runs a local throwaway chain via Yaci DevKit. `just test-integration` spins it up, runs an integration smoke test, and tears it down. `just -f devnet/Justfile dev` starts a persistent devnet that off-chain components connect to automatically, via `.env`.

```bash
just test-integration
```

## Network

The active network is controlled by one variable, `CARDANO_NETWORK` in [`.env`](.env), which every off-chain/CLI component reads at runtime. Trickle is deployed and demoed on **preprod** (see the deployment table above):

```bash
CARDANO_NETWORK=preprod
```

To target a different network, edit that line to `preview`, `preprod`, or `mainnet`, and re-run your component's `just` task — run `deploy` first on a network Trickle hasn't registered on yet. Set `DEMETER_API_KEY` to use a Demeter Blockfrost-compatible port, free and requiring no registration (standard Blockfrost registration itself closed on 1 Dec 2026). The frontend (`frontend/.env`) reads its own copy of this choice — see "Try it in 3 minutes" above.

---

Trickle vests tokens linearly to whoever holds a stream's receipt. Built on Cardano with Aiken and MeshJS.
