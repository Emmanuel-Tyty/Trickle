# Trickle

Trickle turns a token-vesting schedule into a tradable NFT: lock tokens once, and a receipt token is minted that vests the lock linearly to whoever holds it. Send the receipt and you send the unclaimed future of the stream — no custom contract, no re-signing, just a normal wallet-to-wallet (or marketplace) transfer. Built for projects paying contributors or investors over time who also want those positions liquid: payroll streams, vesting grants, launchpad allocations.

Business case (market, revenue model, risks): [`BUSINESS.md`](BUSINESS.md).

## Try it in 3 minutes

1. `cd frontend && cp .env.example .env`, then fill in `VITE_BLOCKFROST_DEMETER_URL=https://cardano-preprod.blockfrost-m1.dmtr.host` and `VITE_BLOCKFROST_DEMETER_KEY=blockfrost16fl2tqymxgyk503nfe5` — a free, hackathon-provisioned Demeter port we're sharing for judges, preprod-only, no money or registration involved. If it's rate-limited from shared use, claim your own in 30 seconds at [demeter.run](https://demeter.run) (Cardano Preprod → Blockfrost).
2. `just frontend` from the repo root, then open the printed `localhost` URL.
3. Install a CIP-30 wallet extension (e.g. [Eternl](https://eternl.io) or [Nami](https://namiwallet.io)), switch it to **Preprod**, and fund it from the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). Connect it in the top-right corner.
4. On the **Create** tab, click **Upload CSV** and pick [`demo/demo.csv`](demo/demo.csv) — see [`demo/README.md`](demo/README.md) for how to point it at a wallet you actually hold — then **Create streams**.
5. Open the second wallet that now holds a receipt, connect it instead, and claim what's vested so far from the **Claim** tab. Check **My streams** from the first wallet to watch the position you created.

## Deploy (Vercel)

`vercel.json` at the repo root is ready for a one-click Vercel import — root directory stays the repo root (the frontend depends on `../off-chain` via a `file:` link, so Vercel needs the whole repo checked out, not just `frontend/`):

- **Install**: `cd off-chain && npm install && cd ../frontend && npm install`
- **Build**: `cd off-chain && npm run build && cd ../frontend && npm run build` — off-chain's build only reads the already-committed `blueprint/plutus.json` (no Aiken toolchain needed at deploy time)
- **Output directory**: `frontend/dist`
- **Environment variables** (Vercel project settings, same keys as `frontend/.env.example`): `VITE_PROVIDER`, `VITE_BLOCKFROST_DEMETER_URL`, `VITE_BLOCKFROST_DEMETER_KEY`, `VITE_NETWORK`

## Deployed on preprod

| | |
|---|---|
| Vesting script hash (`V`, library's, unmodified) | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` |
| Trickle script hash (`H`) / receipt policy id | `355918c7916ddbd17cad0e34a31644530119e9d943ac03e34f593393` |
| `Script(H)`'s stake credential registration | [`1954e85a4b6b141215ca993fb8571f9a87196fc8bdb017657adcc2f87a3d57c0`](https://preprod.cardanoscan.io/transaction/1954e85a4b6b141215ca993fb8571f9a87196fc8bdb017657adcc2f87a3d57c0) |
| Example stream address (one real `sid`) | `addr_test1zq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghv0q7ej26yqsvthgwx6quwzppzcssw0m6qk56waasn4artyq39t6cx` |

Demo transactions (end-to-end: create two streams, land one receipt in an independently-generated second wallet, that wallet claims on its own):

- Create: [`4c25e90fdffd7d04a138c407f98ab771f4b2c07b31d542a219d52081c7be03d0`](https://preprod.cardanoscan.io/transaction/4c25e90fdffd7d04a138c407f98ab771f4b2c07b31d542a219d52081c7be03d0)
- Claim (second wallet, independent of the creator): [`819b61336bde4f6121113e78744870e94723adf61cb45374710848dd06cfa7d6`](https://preprod.cardanoscan.io/transaction/819b61336bde4f6121113e78744870e94723adf61cb45374710848dd06cfa7d6)

No reference scripts are published yet — every transaction attaches the Plutus script inline. Trickle's validator isn't large enough for reference scripts to be worth the extra deployment step at this stage.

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

- **One receipt per stream.** `sid`, a 28-byte id, is derived on-chain and off-chain from a spent seed UTxO (so it can never repeat) and becomes both the receipt's token name and the stream's own address (its stake credential) — the token name tells you where to look, with no indexer needed.
- **Minting is gated.** Trickle's `mint` handler (`trickle.ak`) only lets a receipt be minted alongside a correctly funded, well-formed stream output in the same transaction — never a bare, unbacked token.
- **Claiming is gated by possession, not identity.** The library's vesting validator requires a zero-ada withdrawal from `Script(H)` to authorize a claim; Trickle's `withdraw` handler only allows that when the transaction's own inputs actually contain the matching receipt. Move the receipt and claim rights move with it, completely — no allowlist, no re-signing by the original sender.
- **Authenticity is a reader problem, not a chain problem.** Because the library lets anyone send ada to a stream's address, a stream's *canonical* state is defined as the datum from the receipt's own mint transaction (fetched from chain data, never from metadata) — anything at that address with a different datum is shown as "unverified" and excluded from totals and claim buttons.

Full detail: [`spec/trickle.md`](spec/trickle.md).

## What's ours vs. the library

`input-output-hk/contracts-library-aiken`'s `vesting/linear` validator is used **entirely unmodified** — Trickle never forks or edits it. On top of it, Trickle adds:

- The `trickle.ak` multi-validator: a mint policy that gates receipt creation to real, well-formed streams, and a withdraw-zero handler that gates claims to whoever actually holds the receipt.
- The `sid` addressing scheme — deriving a stream's identity and address from a spent seed, shared byte-for-byte between the Aiken and TypeScript sides (tested against shared vectors).
- Bulk stream creation (`createStreamsParts`) — any number of streams, one shared seed, one transaction.
- The canonical-datum authenticity reader (§2.5 of the spec) — Trickle's own logic, since the library has no concept of "which copy at this address is the real one."
- The entire frontend.

## Security notes

Full threat model and protocol invariants: [`spec/trickle.md`](spec/trickle.md) §6–7. In brief: every mint is checked against a well-formed, honestly-funded stream (closing the gap the library itself leaves open); every claim requires the actual receipt as a transaction input, so double-satisfaction and receipt forgery aren't possible; stream authenticity is decided from chain data alone, never from metadata.

Known, deliberate limitations:

- **No cliff.** Vesting is purely linear from `start_time` to `end_time`.
- **No early cancel short of `recovery_time`.** The locker can only recover a stream's remainder after the schedule's own recovery time has passed.
- **Ada locked in a stream is not staked.** The stream address's stake credential holds `sid`, not a real staking key — a stated tradeoff of the addressing scheme, not an oversight.
- **Surplus is sweepable by design of the library.** Extra ada, extra quantity of a listed asset, or any unlisted token sitting at a stream's address beyond its scheduled totals can be swept by whoever claims first — this is the library's own behavior, not something Trickle adds or can close.
- **Burning a receipt strands its stream until recovery.** `Burn` is out of scope for this hackathon (see the plan); a burned receipt leaves its stream's assets unclaimable until the original locker's `recovery_time`.

**Known issues, not yet fixed** (found in review, flagged honestly rather than silently patched or hidden):

- **"My streams" truncates past 100 streams, and a provider outage looks like zero streams.** `fetchCollectionAssets` doesn't follow pagination, and Mesh's `BlockfrostProvider` swallows the underlying HTTP error and returns an empty list instead of throwing — so a rate limit or outage currently reads as "you haven't created any streams yet" rather than a visible error.
- **A multi-batch create (>20 streams) can race its own seed UTxO.** Each batch reads the wallet's UTxOs fresh via `readPayer`; submitting batch *N* and immediately reading for batch *N+1* can pick a UTxO the wallet/indexer hasn't yet marked spent, failing that batch (`BadInputsUTxO`). A failed batch also doesn't currently isolate itself from the rest of the submitted rows for a clean retry.
- **Multi-asset (native-token) streams aren't viewable in the UI.** `trickle-off-chain` and the validator already support any asset bundle, but Claim/My Streams only ever look at the ada entry — a non-ada stream shows `0 / 0 ADA` with claim disabled.

## Tests

```bash
just test   # on-chain (aiken check) + off-chain unit tests + devnet e2e, in that order
```

- **On-chain** (`on-chain/`, `aiken check`): every mint/withdraw check (M1–M9, W1–W2) and the `sid` derivation, including the lookalike/double-satisfaction edge cases from spec §5.1.
- **Off-chain unit tests** (`off-chain/`, co-located `*.test.ts`): `sid` derivation parity with Aiken, datum encode/decode round-tripping (verified against a real preprod datum), stream addressing, and every transaction builder.
- **Devnet e2e** (`just test-integration`, Yaci DevKit, short schedules): the full lifecycle on a live local chain — bulk create, multi-asset streams, partial and full claims, receipt transfer then claim by the new holder, recovery, and both lookalike cases from spec §2.5.
- Additionally verified against **real preprod transactions** (not just devnet): deployment, demo stream creation, and an end-to-end claim by a wallet independent of the creator (see the deployment table above).

**Max streams per `createStreams` transaction**: measured directly on a Yaci devnet (not guessed) — single-asset (ada-only) streams hit the transaction's execution-memory budget at 27 (26 succeeds, 28 needs 17.3M of the 16.5M a tx may use; CPU steps aren't the binding constraint). The frontend batches in groups of 20 by default, leaving headroom for a real batch's longer addresses and any multi-asset rows, which cost more memory per stream than the plain case this was measured with.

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

The active network is controlled by a single variable — `CARDANO_NETWORK` in [`.env`](.env) — which every off-chain/CLI component reads at runtime. Trickle is deployed and demoed on **preprod** (see the deployment table above):

```bash
CARDANO_NETWORK=preprod
```

To target a different network, edit that one line to `preview`, `preprod`, or `mainnet` and re-run your component's `just` task (re-running `deploy` first on a network Trickle hasn't registered on yet). Set `DEMETER_API_KEY` to use a Demeter Blockfrost-compatible port (free, no registration — standard Blockfrost registration itself is closed as of 1 Dec 2026). The frontend (`frontend/.env`) reads its own copy of this choice — see "Try it in 3 minutes" above.

---

Trickle vests tokens linearly to whoever holds a stream's receipt. Built on Cardano with Aiken and MeshJS.
