# Trickle

Trickle turns a token-vesting schedule into a tradable NFT. Lock tokens once, and a receipt token mints that vests the lock linearly to whoever holds it. Send the receipt and you send the unclaimed future of the stream — no custom contract, no re-signing, just a normal wallet transfer. Built for projects that pay contributors or investors over time and want those positions liquid: payroll streams, vesting grants, launchpad allocations.

**Live:** [trickle-rosy.vercel.app](https://trickle-rosy.vercel.app) (preprod). Business case: [`BUSINESS.md`](BUSINESS.md).

## Try it yourself

Takes about 20 minutes — most of it just waiting for the stream to vest, not active work.

1. `cd frontend && cp .env.example .env`, then set `VITE_BLOCKFROST_DEMETER_URL=https://cardano-preprod.blockfrost-m1.dmtr.host` and `VITE_BLOCKFROST_DEMETER_KEY=blockfrost16fl2tqymxgyk503nfe5`. This is a free Demeter port we're sharing for judges — preprod only, no money or registration involved. If it's rate-limited, claim your own at [demeter.run](https://demeter.run) (Cardano Preprod → Blockfrost).
2. `just frontend` from the repo root, then open the printed `localhost` URL.
3. Install a CIP-30 wallet (e.g. [Eternl](https://eternl.io) or [Nami](https://namiwallet.io)), switch it to **Preprod**, and fund it from the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). Connect it top-right.
4. On **Create**, click **Upload CSV** and pick [`demo/demo.csv`](demo/demo.csv) — see [`demo/README.md`](demo/README.md) for the exact times to set, short on purpose so you don't wait around — then **Create streams**.
5. **This is the part that matters**: the wallet that received the receipt doesn't have to be the one that claims it. Send the receipt NFT on to a second wallet — any normal transfer — before claiming anything. That's the actual idea: a vesting position you can trade like any other asset.
6. Connect whichever wallet holds the receipt now, and claim what's vested from **Claim**. Check **My streams** from the original creating wallet to see the position you locked.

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
3. **Claim from the new wallet.** [`28664de4...2027`](https://preprod.cardanoscan.io/transaction/28664de44716f8879701e07f1fc7d9ba8ed0190bdef2587e9d3620a261c20276) — a partial claim, mid-vesting: 6.83 ADA released to the new holder, 3.17 ADA still locked and vesting at the same address, same terms. The new holder can come back and claim the rest once it's vested, same as any other stream.

A separate, earlier demo shows the same loop ending in a full claim (100% vested) instead of a partial one:

- Create: [`4c25e90fdffd7d04a138c407f98ab771f4b2c07b31d542a219d52081c7be03d0`](https://preprod.cardanoscan.io/transaction/4c25e90fdffd7d04a138c407f98ab771f4b2c07b31d542a219d52081c7be03d0)
- Claim (second wallet, independent of the creator): [`819b61336bde4f6121113e78744870e94723adf61cb45374710848dd06cfa7d6`](https://preprod.cardanoscan.io/transaction/819b61336bde4f6121113e78744870e94723adf61cb45374710848dd06cfa7d6)

No reference scripts are published yet. Every transaction attaches the Plutus script inline — the validator isn't large enough yet for a reference script to be worth the extra deployment step.

## How it works

```mermaid
flowchart LR
    Alice["Alice (sender)"] -->|createStreams: locks tokens| UTxO["Stream UTxO<br/>Script(V), stake = sid"]
    Alice -->|mints, in the same tx| Receipt["Receipt NFT (sid)"]
    Receipt -->|sends| Bob["Bob"]
    Bob -->|sends| Carol["Carol"]
    Carol -->|holds receipt, submits claim| Check{"withdraw-zero check:<br/>does this tx's inputs<br/>contain the matching receipt?"}
    Check -->|yes| Claim["Claim succeeds —<br/>vested amount released to Carol"]
    UTxO -.->|claim reads vested amount from here| Check
```

- **Alice** locks tokens into the stream UTxO and mints the receipt, in one transaction.
- **Bob** receives the receipt from Alice, then sends it on to **Carol** — a normal wallet-to-wallet transfer, nothing Trickle-specific.
- **Carol** holds the receipt now, so she submits the claim. Trickle's withdraw-zero check looks at the transaction's own inputs: does it actually contain the receipt matching this stream's `sid`? If yes, the claim is authorized and the vested amount releases to Carol. Alice and Bob are never checked or involved again — the receipt is the only thing that matters.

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

Threat model, invariants, and limitations: [`SECURITY.md`](SECURITY.md). Full detail in [`spec/trickle.md`](spec/trickle.md) §6–7.

## Tests

```bash
just test   # on-chain (aiken check) + off-chain unit tests + devnet e2e, in that order
```

- **On-chain** (`on-chain/`, `aiken check`, 462 checks): every mint/withdraw check (M1–M9, W1–W2) and the `sid` derivation, including the lookalike/double-satisfaction edge cases from spec §5.1; property tests (`aiken-lang/fuzz`) that sid derivation never collides across sampled seeds and mint positions, that a well-formed stream is accepted and a bad `start`/`end`/`recovery` ordering is rejected across sampled amounts and dates, and that a missing receipt is always rejected across a random number of stream inputs; and named attack scenarios (`attacks.test.ak`) — double-minting one sid, a stream output sent to the wrong stake credential, two streams sharing a datum but not a sid, a receipt sitting in a reference input instead of a spent one, and a seed that's only referenced, never spent.
- **Off-chain unit tests** (`off-chain/`, co-located `*.test.ts`): `sid` derivation parity with Aiken, datum encode/decode round-tripping against a real preprod datum, stream addressing, and every transaction builder.
- **Devnet e2e** (`just test-integration`, Yaci DevKit, short schedules): the full lifecycle on a live local chain — bulk create, multi-asset streams, partial and full claims, receipt transfer then claim by the new holder, recovery, and both lookalike cases from spec §2.5.
- Also verified against real preprod transactions, not just devnet: deployment, demo stream creation, a wallet-to-wallet receipt transfer, and claims by a wallet independent of the creator (see "Deployed on preprod" above).

**Max streams per `createStreams` transaction**: measured directly on a Yaci devnet, not guessed. Single-asset (ada-only) streams: 27 succeeds, 28 fails — it needs 17.3M of the 16.5M a tx may use. CPU steps aren't the binding constraint, execution memory is. The frontend batches in groups of 20 by default, leaving headroom for longer addresses and multi-asset rows, which cost more memory per stream than the plain case measured here.

## Team

Emmanuel Titi.

## Credits

Built with [cardano-init](https://github.com/input-output-hk/cardano-init), [`contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken) (the `vesting/linear` validator Trickle builds on, unmodified), [MeshJS](https://meshjs.dev), [Aiken](https://aiken-lang.org), and [Yaci DevKit](https://devkit.yaci.xyz).

## Development

```
trickle/
├── on-chain/      # Aiken — validators
├── off-chain/     # MeshJS (TypeScript) — tx building, CLI
├── devnet/        # Yaci DevKit (TypeScript) — local throwaway chain
├── frontend/      # the app
├── blueprint/     # CIP-57 Plutus blueprint (built by on-chain, read by off-chain)
└── spec/          # protocol specification
```

```bash
just build             # build all components (on-chain first, so the blueprint exists)
just test              # build the blueprint, then run every component's tests in order
just test-integration  # spin up a local devnet, run the e2e lifecycle, tear it down
just clean             # remove build artifacts
```

Each component also has its own `build`/`test` (`just build-on-chain`, `just test-off-chain`, etc.) and some have a long-running `dev` — check `just -f <dir>/Justfile --list`.

The active network is one variable, `CARDANO_NETWORK` in [`.env`](.env), read by every off-chain/CLI component. Trickle is deployed on **preprod**. To target a different network, edit that line and re-run your component's `just` task — run `deploy` first on a network Trickle hasn't registered on yet. Set `DEMETER_API_KEY` for a free Demeter Blockfrost-compatible port (standard Blockfrost registration is closed as of 1 Dec 2026). The frontend reads its own copy of this choice in `frontend/.env` — see "Try it yourself" above.

## License

[Apache 2.0](LICENSE).

---

Trickle vests tokens linearly to whoever holds a stream's receipt. Built on Cardano with Aiken and MeshJS.
