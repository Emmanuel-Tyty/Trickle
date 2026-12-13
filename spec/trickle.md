# Trickle protocol spec

Status: **Phase 1 draft, pending approval (Gate 1).** Derived from the build
plan's design (section 4) and corrected against `spec/recon.md`'s Phase 0
findings, which read the actual library source rather than its docs.

Trickle is token vesting where the right to claim is a token: a sender locks
assets once, they vest linearly, and whoever holds the stream's **receipt**
can claim whatever has vested. The receipt is transferable, so claim rights
can move without any contract interaction.

---

## 1. Dependency: the library's `vesting/linear` contract

Trickle builds on `input-output-hk/contracts-library-aiken`'s linear vesting
validator, used **unmodified**. Everything below is a fact about that
contract, confirmed by reading `lib/contracts_library/vesting/linear.ak`,
`vesting/types.ak`, `authorization.ak` and `withdraw_zero.ak` directly
(`spec/recon.md` §3).

**`V`, the vesting validator's script hash, is a fixed constant, not
something Trickle compiles**: the Aiken package ships only the reusable
predicates, with no validator entry point of its own. The actual deployed,
pinned script lives in `@contracts-library/meshjs`'s
`src/vesting/blueprint.ts`:

```
V = 22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1
```

Same on preview, preprod and mainnet. Trickle's on-chain code uses `V` as a
literal `ByteArray` constant. Off-chain, the library's `vestingScript()` /
`vestingScriptAddress()` give the actual compiled script bytes and address.

### 1.1 Datum (immutable for the life of the instance, inline only)

| Field | Type | Notes |
|---|---|---|
| `beneficiary` | `Credential` | Trickle streams always set this to `Script(H)` (§2) |
| `locker` | `Credential` | the sender; always `VerificationKey(sender_pkh)` for Trickle |
| `vesting` | `List<VestedAsset>` (`{ policy, name, total }`) | strictly ascending by `(policy, name)`, no duplicates, totals ≥ 0 |
| `start_time` | `Int` (POSIX ms) | |
| `end_time` | `Int` (POSIX ms) | |
| `recovery_time` | `Int` (POSIX ms) | must be `> end_time` |

### 1.2 Redeemers

`Claim` (beneficiary only) and `Cancel` (locker only). Neither carries data.

### 1.3 Behavior Trickle depends on (verified facts, not assumptions)

- **L1 — script beneficiary authorization.** A `Script(h)` beneficiary/locker
  is authorized purely by the **presence** of a zero-ada withdrawal keyed by
  `h` in the same transaction (`authorization.is_authorized`). The library
  does not inspect what that withdrawal script approved — the withdrawing
  script itself (`trickle.withdraw`, §3) is responsible for that.
- **L2 — continuation rule.** For `k` contract inputs sharing one full
  address (payment **and** stake credential) and byte-identical inline
  datum, the transaction needs at least `k` separate continuing outputs at
  that same address and datum, each independently holding at least
  `total − vested(now)` of every listed asset, holding nothing else beyond
  ada and listed assets, and carrying no reference script. Strictly before
  `end_time`; at or after `end_time` no continuation is required at all
  (full claim).
- **L3 — surplus is unprotected.** Only listed assets up to their totals are
  schedule-protected. Extra ada, extra quantity of a listed asset, or any
  unlisted token can be swept by the beneficiary on the very first claim.
- **L4 — stake credential is free.** Nothing in the vesting validator
  constrains the address's stake part; it only has to match **verbatim**
  between the spent input and every continuation (continuation matching is
  by full address). This is why Trickle can put `sid` there (§2) without the
  library ever knowing.
- **L5 — time and cancel.** `now` is read as the validity range's finite
  lower bound (the tx fails outright without one). `Cancel` requires that
  lower bound to be **strictly after** `recovery_time`.

---

## 2. Trickle's own on-chain surface

One Aiken **multi-validator** `trickle`, two handlers (`mint`, `withdraw`),
one script hash `H`:

- `H` is the **policy id** of every Trickle receipt token.
- `H` is also the `beneficiary` credential, `Script(H)`, written into every
  Trickle stream's datum at creation.
- `trickle` takes `V` (§1, the fixed constant) as a parameter so its address
  derivations can be checked against the actual library address; it takes no
  other parameters unless Phase 2 finds a reason to.

### 2.1 Stream identity and addressing

Every stream gets a unique 28-byte id `sid`. The receipt token is `(H, sid)`,
quantity exactly 1. **A stream's address is derived entirely from `sid`**:
payment credential `Script(V)`, stake credential `Inline(VerificationKey(sid))`.
So the token name gives the address and the address gives the UTxO — no
indexer needed to find a stream (§6).

Tradeoff, stated plainly for the README: **ada in a Trickle stream is not
staked**, because the address's stake part is an id, not a real staking key.

### 2.2 `sid` derivation (domain-separated, fixed-width — must match byte for byte off chain)

```
sid_i = blake2b_224( "TRICKLE/SID/v1"        -- 14-byte ASCII domain tag
                     ++ seed.transaction_id   -- 32 bytes
                     ++ u16_be(seed.output_index)
                     ++ u16_be(i) )
```

for `i` in `0 .. n-1`, where `n` is the number of `H`-policy tokens minted in
the transaction and `seed` is a specific consumed `OutputReference`.
`seed.output_index` and `i` must each fit in `0..65535`; a value outside
that range **fails** the mint on both sides (on chain, and in the off-chain
`sid.ts` that must reproduce this exactly — proved with shared test
vectors, §5).

### 2.3 `trickle.mint` — redeemer `Create { seed: OutputReference }`

Checks, all of which must hold or the mint fails:

| # | Check |
|---|---|
| M1 | `seed` is spent as an input in this transaction (one-shot uniqueness) |
| M2 | Every token minted under policy `H` has quantity exactly `1`; the set of names minted is exactly `{sid_0 .. sid_(n-1)}` for the `seed`-derived `sid_i`; `n ≥ 1` |
| M3 | For each `sid_i`, there is **exactly one** transaction output at address `(Script(V), Inline(VerificationKey(sid_i)))` |
| M4 | That output's datum is an **inline** datum decoding to `VestingDatum` |
| M5 | That datum's `beneficiary == Script(H)` |
| M6 | That datum's schedule satisfies `start_time < end_time < recovery_time` |
| M7 | That datum's `vesting` list is well-formed: strictly ascending `(policy, name)` keys, no duplicates, every `total ≥ 0`, **at least one `total > 0`** |
| M8 | That output's value holds **at least** each listed total, and holds **no assets other than** ada and the listed ones |
| M9 | That output carries **no reference script** |

Redeemer `Burn` (cut from this hackathon's scope — see §7 and the build
plan's Phase 7): would require every `H`-policy mint quantity to be negative.
Not implemented; `trickle.mint`'s `Burn` branch, if present at all, simply
fails unconditionally so there is no half-built, untested path live on chain.

**Why this exists:** the library never validates a lock (§1.3, implicit —
nothing in `validate_claim`/`validate_cancel` checks how the UTxO being spent
came to exist). M1–M9 close that gap for every stream Trickle itself creates:
a Trickle receipt can only ever correspond to one well-formed, honestly
funded stream, created atomically with it.

### 2.4 `trickle.withdraw` — redeemer `Claim`

Runs as the zero-ada withdrawal that satisfies L1 for `Script(H)` in every
claim transaction. For **every** transaction input whose payment credential
is `Script(V)` and whose inline datum's `beneficiary == Script(H)`:

| # | Check |
|---|---|
| W1 | Its address's stake credential is `Inline(VerificationKey(sid))` for some `sid` — fail if it's missing or any other kind of credential |
| W2 | The transaction's own inputs (any input — in practice the holder's wallet UTxO) contain at least 1 unit of `(H, sid)` — that specific input's own `sid`, read from its own stake credential |

Nothing else — the library validator (not `trickle.withdraw`) enforces
amounts, the schedule, and continuation integrity. This check is
**per Trickle input**: a transaction may spend several Trickle stream inputs
with different `sid`s in one transaction, each needing its own matching
receipt present; a Trickle input is never satisfied by *some* Trickle
receipt being present, only by *its own*. Inputs at a real stream address
that are **not** Trickle's own (wrong `beneficiary`, or — see §2.5 — a
lookalike at the real address but with a different datum) are simply
ignored by this loop; they're the library's problem, not `trickle`'s.

**Double satisfaction** is closed by `sid` uniqueness: one receipt can only
ever be the right receipt for its own stream's address, because the stake
credential (hence the address) is `sid`, and `sid` is unique per mint.

**Precise invariant** (do not overstate this anywhere — README included):
one receipt identifies **one logical vesting position**, which may in
principle span several UTxOs at that position's address (§2.5) — not "one
receipt, one UTxO, forever."

### 2.5 Stream authenticity — the lookalike problem

Because the library never validates locks, **anyone** can send ada to a real
stream's address `(Script(V), Inline(VerificationKey(sid)))` with any datum
at all, including one claiming `beneficiary = Script(H)`. Trickle's mint
policy only runs once, at creation, so it has no way to prevent this
afterward.

What a lookalike can and cannot do:
- **Cannot steal.** Spending the genuine stream still needs the real
  receipt (W2), and the library still enforces the schedule and amounts
  regardless of what else sits at that address.
- **Can only pay the real receipt holder**, or its own funder back after its
  *own* recovery time, if that funder set `locker` to themselves.
- **Can mislead a buyer on value.** A seller holding a receipt could fund a
  lookalike at their own stream's address with a large total, set
  `locker = seller`, a near-future `recovery_time`, then sell the receipt to
  a buyer who values "everything at this address" — and cancel the
  lookalike right after the sale. This matters precisely because receipts
  are meant to be tradable positions.

**The rule, enforced entirely off chain, by the reader, from chain data
only:**

> The **canonical datum** of a stream is the inline datum of the stream
> output created in the receipt's **own mint transaction**. A UTxO at the
> stream's address counts as **authentic** only if its datum is byte-
> identical to the canonical datum. Anything else is shown as
> **"unverified"**: excluded from totals, claim buttons, and valuations.

Derivation, chain data only:
1. Find the receipt `(H, sid)`'s first mint transaction (§6.2 for the exact
   provider call and its one caveat).
2. Fetch that transaction; confirm it actually minted `(H, sid)` with
   quantity 1.
3. In its outputs, find the one at the derived stream address. The mint
   policy (M3) guarantees there's exactly one in that transaction; if the
   lookup doesn't find exactly one, treat the receipt as invalid.
4. That output's inline datum is the canonical datum.

**CIP-25 metadata is display-only, never a security input** — Plutus
scripts can't see it, so nothing guarantees it matches the stream, and a
transaction cannot contain its own hash, so storing `mint_tx` or a
`datum_hash` in metadata would be both meaningless and misleading. **No
metadata fallback**, ever: if a provider can't return the mint transaction,
the UI shows "cannot verify" and offers no claim button, full stop.

Exact-copy lookalikes (byte-identical canonical datum, funded by a third
party) **are** treated as authentic — on purpose. A funder who does this
gives up control of that money for good: it can only go to the receipt
holder (by claiming) or back to the *original* locker (after the *original*
recovery time), never back to the funder. It makes the position genuinely
more valuable and can't be used to fake value and pull out. This distinction
— the content of the datum, not who paid into the address — is the whole
rule, and it is deliberate.

No on-chain anchor token closes this gap, because the library only lets
continuations hold listed assets (adding an anchor would need changing the
library itself) — out of scope, noted as future work.

---

## 3. Transactions

### 3.1 `createStreams(rows)`

- Spends: sender wallet UTxOs, including one designated `seed`.
- Mints: `n` receipts under `H`, redeemer `Create { seed }`.
- Per row `i`: a `lockParts`-built stream output (library builder, reused —
  `datum = { beneficiary: Script(H), locker: VerificationKey(sender_pkh),
  vesting, start, end, recovery }`), plus a separate plain output sending
  receipt `(H, sid_i)` with min-ada to `recipient_i`.
- CIP-25 (label 721) metadata per receipt for wallet display only — name,
  asset, total, start, end, description. Never a security input (§2.5).
- Default `recovery_time = end_time + 90 days`, configurable per row.
- Batching: cap `n` per tx at whatever devnet measurement finds (start
  around 20; record the real number in the README, test 9 in §5); split
  larger CSVs into sequential transactions.
- Partial-batch failure: per-batch status (submitted/failed/not-started).
  Rows from a submitted batch are already live and must never be
  resubmitted; retry only failed/unstarted rows.

### 3.2 `claim(streams[])`

- Spends: the stream UTxO (library `claimParts`, reused, `authorizer` set to
  invoke `trickle.withdraw`), plus a wallet UTxO holding the matching
  receipt. **One UTxO per stream address per tx (`k = 1`)** — if a stream
  has extra authentic copies (§2.5), claim them in separate transactions.
  Different streams (different addresses) may share one transaction.
- Withdraws: zero ada from `Script(H)`, redeemer `Claim`, satisfied by
  `trickle.withdraw` (W1, W2) running against every Trickle input present.
- Validity range: lower bound = current tip slot minus ~60s (and ≥
  `start_time`); upper bound = lower bound + ~10 minutes. Vested amount is
  always computed off chain from this **same** lower bound, never from
  `Date.now()`. Expiry surfaces as a clear "transaction expired, try again"
  error with fresh bounds on retry.
- Outputs: continuation(s) per `lockParts`/`claimParts`'s own logic (partial
  claim only), claimed amount(s) to the holder, receipt back to the holder.
- Collateral: from the holder's wallet.

### 3.3 `recover(stream)`

Library `cancelParts`, signed by the locker, validity lower bound strictly
after `recovery_time`.

### 3.4 `transfer`

A plain wallet send of the receipt token. No contract interaction.

---

## 4. Reading chain state (no indexer, no backend)

| Need | How |
|---|---|
| All receipts ever minted | `fetchCollectionAssets(H)` |
| Who holds a given receipt | `fetchAssetAddresses(H + sid)` |
| A stream's UTxO(s) | derive the address from `sid`, read it, keep only UTxOs whose datum matches the canonical datum (§2.5); none left means fully claimed or recovered |
| Canonical datum | §2.5's 4-step derivation from the receipt's mint tx, never from metadata |
| Sender's streams | all streams with `datum.locker == my payment key hash` |
| Holder's receipts | the connected wallet's own balance |
| Live accrual | computed client-side from the datum and `Date.now()` (display only — the tx itself always uses its own validity lower bound, §3.2) |

**Correction found while building the frontend (Phase 5), recorded here per
the "flag disagreement, don't silently pick one" rule**: §5 of
`spec/recon.md` states Mesh's wrapped `fetchTxInfo` returns outputs with
datum fields on both providers. Checking this against a real deployed
stream on preprod, Mesh's `KoiosProvider` does **not** actually surface
`tx_info`'s per-output `payment_addr`/`datum_hash`, nor does it expose
`datum_info` or `address_info` at all. Every one of those three — plus the
canonical-datum derivation's own `asset_info`/`tx_info` calls — go straight
to Koios's REST API instead of through Mesh's `IFetcher`, which is also
what made batching trivial: `asset_info`, `tx_info`, `datum_info` and
`address_info` **all accept arrays** (confirmed directly), so every sid
currently in view is looked up in one bulk call each — 4 total round trips
regardless of how many streams exist — rather than repeating the lookup
per sid. (Confirmed this actually matters: a dozen real streams took close
to a minute with one lookup per sid, ~3s with the bulk version.)

Separately: Mesh's own CBOR/plutus-data parsing (`@meshsdk/core-cst`,
underpinning both `decodeVestingDatum` and anything that reads an inline
datum, including `fetchAddressUTxOs`) is **not safe to call concurrently**
in a browser — confirmed directly, decoding the same real datums always
succeeds sequentially but throws partway through when run in parallel.
Reading each stream's UTxOs via raw `address_info` (whose `inline_datum`
comes back as plain bytes already, no parsing needed) sidesteps this for
the network step; only the final `decodeVestingDatum` call needs
serializing, and it's pure in-memory parsing, not a network round trip, so
serializing just that costs nothing.

Implemented once against this pattern, Koios first — Blockfrost stopped
accepting new registrations 1 Dec 2026 and most judges won't have a key.
**Client-side cache — the exact rule, since getting this wrong once
already broke a real stream**: a canonical datum, once *found* (verified
`ok`), truly never changes and is safe to cache forever, and a stream with
a verified canonical datum but no UTxO left (fully claimed/recovered,
`spent`) is equally permanent. **Neither of those is the same as "couldn't
verify yet"** — a mint not found, or an indexer lag right after creation —
which must retry on its own schedule (capped backoff), never be cached as
if it were the permanent case. Collapsing "not found yet" into "gone
forever" is exactly the bug that happened: a freshly created, perfectly
valid stream got cached as permanently unavailable because one early
lookup landed during indexing lag. Throttle and retry on 429s/5xxs with a
shared backoff, not one independent retry loop per in-flight lookup.

### 6.2 "First mint tx" mechanism and its one caveat

Koios's `asset_info` (wrapped by Mesh's `fetchAssetMetadata(unit).mintingTxHash`)
reports the asset's **most recent** mint/burn, not necessarily the
chronologically first mint. This is safe for Trickle exactly because `Burn`
is cut from scope (§2.3, §7): every `(H, sid)` is minted exactly once, ever,
and never burned, so "most recent" and "first" are the same transaction. If
`Burn` is ever revived, this mechanism must be replaced with a full
`asset_history` walk to the earliest entry — recorded here so it's a
deliberate, documented tradeoff, not a latent bug.

---

## 5. Required tests

### 5.1 Aiken (`aiken check`)

Mint:
1. valid single stream passes
2. valid batch of 3 streams passes
3. seed not spent fails
4. quantity 2 for one `sid` fails
5. extra token with a non-derived name fails
6. missing stream output for a `sid` fails
7. two stream outputs for one `sid` fails
8. stream output at a wrong stake credential fails
9. `beneficiary` not `Script(H)` fails
10. `start_time >= end_time` fails, and `end_time >= recovery_time` fails
11. underfunded output fails
12. unlisted token in the stream output fails
13. unsorted or duplicate `vesting` list fails
14. all totals zero fails
15. stream output with a reference script fails

Withdraw:
16. claim with the matching receipt in the inputs passes
17. claim with no receipt fails
18. claim with a receipt for a different `sid` fails
19. two Trickle stream inputs with the **same** datum (same `sid`) — the
    authentic original plus an exact-copy lookalike, §2.5/§4.4.1 — **pass**
    with one receipt present: the check is per-`sid`, not per-input, so one
    receipt legitimately authorizes claiming across every UTxO sharing it
    (invariant I1). Caught here rather than written as "fails" (Phase 1
    drafting error, corrected while implementing §2.4): that wording
    contradicted I1 and §2.5's own design.
20. two Trickle stream inputs with **different** datums (different
    `sid`s), both receipts present, passes; with only one receipt, fails
21. a Trickle stream input with a missing or non-key stake credential fails
22. inputs from non-Trickle vesting streams (a different `beneficiary`) are
    ignored, not rejected

`sid`:
23. `seed.output_index` or `i` above 65535 fails (no truncation, no wraparound)
24. property test: `sid` derivation never collides for distinct `(seed, i)`
    pairs across sampled inputs

### 5.2 Devnet e2e (`just test`), short schedules (seconds–minutes)

1. Deploy: register `Script(H)`, publish reference scripts.
2. Create 3 streams in one tx, wallet A → recipients B, C, D. Assert 3
   stream UTxOs at the derived addresses with correct datums, and B, C, D
   each hold one receipt.
3. Multi-asset: a stream with ada + a test token on one schedule.
4. B partial-claims mid-schedule; amount is approximately right, the
   continuation holds the rest.
5. B sends the receipt to E; E claims successfully; B's claim attempt now
   fails.
6. Full claim after `end_time`: no continuation remains.
7. Recover: A cancels a stream after `recovery_time` and gets the
   remainder.
8. Negative: a claim with the wrong receipt is rejected by the node.
9. Batch limit: find and record the max streams per `createStreams` tx.
10. Different-datum lookalike (§2.5): the reader excludes it; the authentic
    claim still works; the lookalike's own locker can only cancel it after
    its own recovery time.
11. Claim two streams with different datums, held by the same wallet, in
    one transaction.
12. Exact-copy lookalike (§2.5): counted as authentic; the holder can claim
    it; the funder cannot get it back; only the original locker can recover
    it, only after the original `recovery_time`.

### 5.3 TS unit tests

- `sid` derivation matches known Aiken vectors byte-for-byte (shared test
  vectors between `sid.ts` and the Aiken `sid` module).
- Canonical datum derivation from a real mint tx.
- "Cannot verify" when the mint tx is unavailable.
- Invalid receipt when the mint tx has zero or two matching stream outputs.

---

## 6. Protocol invariants (hold regardless of which tests exist)

| # | Invariant | Enforced by |
|---|---|---|
| I1 | One receipt identifies one logical vesting position | `sid` from a spent seed + mint policy |
| I2 | Every minted receipt corresponds to exactly one well-formed, funded stream created in the same tx | `trickle.mint` (M1–M9) |
| I3 | Only the current receipt holder can claim | `trickle.withdraw` (W1, W2) + library beneficiary check |
| I4 | Claims never exceed the vested amount | library `vesting/linear` |
| I5 | Partial claims leave the original terms byte-identical | library (continuation datum equality) |
| I6 | Only the original locker can recover, only after `recovery_time` | library `Cancel` |
| I7 | Moving the receipt moves claim authority completely | `trickle.withdraw` checks presence, not identity |
| I8 | Readers separate canonical stream state from unverified outputs, using chain data only | reader, §2.5 |
| I9 | Funds a third party adds to a stream can never return to that third party | library + canonical-datum rule |

---

## 7. Threat model

| Threat | Mitigation |
|---|---|
| Forged receipt for an existing stream | `sid` derived from a spent seed — mintable once |
| Minting receipts without a real, funded stream | mint checks the exact stream output and its funding (M3–M9) |
| Malformed stream (bad dates, unsorted list, extra tokens) | mint validates every field |
| One receipt claiming several streams | per-input `sid` check (W2), unique `sid` per stream |
| Claiming without holding the receipt | withdraw requires the receipt in the tx's own inputs |
| Taking more than vested | enforced by the library validator |
| Datum tampering on continuation | enforced by the library (byte-identical datum) |
| Withdraw-zero script unregistered | one-time deploy step, e2e test 1 |
| Lookalike output at a stream address (no theft, but misleading) | canonical-datum rule, e2e 10 and 12, §2.5 |
| Forged or misleading CIP-25 metadata | metadata is display-only, never a security input |
| Non-atomic receipt sale (pay off chain, seller never sends / claims first) | out of scope for the protocol — sell only through an atomic swap, never "pay then I'll send" |
| Claim builder miscounting continuations when several UTxOs share a stream address | builder spends one UTxO per stream address per tx (`k = 1`) |
| Slot/time drift on validity bounds | tight bounds from the latest tip; vested amount from the tx's own lower bound; clear expiry + retry |
| Partial failure in bulk creation | per-batch status; retry only failed/unstarted rows |
| Provider can't return the mint tx | UI shows "cannot verify," no metadata fallback |
| `sid` derivation ambiguity | domain-separated, fixed-width encoding; shared Aiken/TS test vectors |
| Front end on the wrong network | network guard, refuses mainnet |
| Leaked keys | `.env`/`.env.local` gitignored; deployer key used only by CLI recipes |

**Known limitations** (state plainly in the README, not just here): no
cliff; no early cancel by the sender; ada in a stream is not staked; surplus
ada above listed totals is sweepable by design of the underlying library;
burning a receipt (if ever implemented) before the stream finishes strands
it until recovery.

## 8. Monetization

Business case, revenue model and risks: [`BUSINESS.md`](../BUSINESS.md).

**Implemented**: an interface fee — `createStreams`'s frontend tx builder
adds one extra output per batch, a percentage (`VITE_FEE_BPS`, default
0.5%) of that batch's own locked ada, sent to `VITE_FEE_TREASURY_ADDRESS`.
Off by default (no address configured, no fee output at all) and purely
off-chain: `trickle-off-chain`'s `createStreamsParts` itself is untouched,
the fee output is appended by the frontend only (`frontend/src/config.ts`,
`CreateScreen.tsx`).

**Not enforced by the contract.** Anyone building against
`trickle-off-chain` directly, or calling the validator from another
client, skips the fee entirely — this is a real gap, not an oversight.
**Future work**: a protocol fee enforced in `trickle.mint` itself (e.g.
via the library's own settings validator) is the real next step, closing
that gap in a way the interface-level fee structurally cannot.
