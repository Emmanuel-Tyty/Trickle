# Trickle — business case

## 1. Problem

Cardano projects with token allocations need vesting, and the people holding those allocations can't move or sell the position while it's locked.

Take Midnight's NIGHT token unlock as a concrete example: four tranches released over 360 days, through a custom one-off claim portal built just for that distribution. Each holder's unclaimed position is stuck to a single address — if they want liquidity before the tranche unlocks, there's no way to sell or transfer it. Every holder also has to track their own unlock dates and remember to come back and claim. This pattern repeats across any project doing vesting: investor allocations, team grants, launchpad distributions, payroll streams — the position is always non-transferable and the UX is always "build a bespoke portal and hope people remember to check it."

## 2. Product

Trickle turns a vesting schedule into a tradable NFT. Locking tokens once mints a receipt that vests linearly to whoever holds it — sending the receipt sends the unclaimed future of the stream, no custom contract, no re-signing, just a normal wallet-to-wallet or marketplace transfer. Built on [ContractsLibrary](https://github.com/input-output-hk/contracts-library)'s audited linear-vesting primitive, so the core math and fund-safety invariants aren't something we wrote from scratch — Trickle adds the receipt-as-claim-right layer, the batch creation path, and the authenticity checks that make a receipt's claim trustworthy from chain data alone.

## 3. Customers

- **Token projects** running investor or team vesting who want holders to have liquidity without undermining the vesting schedule itself.
- **Launchpads** that need a standard vesting primitive for every project they list, instead of each project building its own portal.
- **DAOs and protocols** paying contributors over time (payroll streams, contributor grants) who want those positions to be sellable, transferable, or usable as collateral.

## 4. Evidence this is a real market

- **Streamflow** (Solana): 1.3M+ users, 40,000+ projects using its vesting/streaming infrastructure. Revenue model is a flat fee plus a percentage of tokens locked — proof that projects will pay a protocol fee for vesting infrastructure rather than build their own.
- **Sablier**: reports that 37% of its streams were created as transferable — direct evidence that a meaningful share of senders and recipients choose transferability when it's offered as an option, not a niche feature nobody picks. That's the core bet Trickle is making, not a hypothetical.
- **Cardano-specific gap**: in our review we didn't find a Cardano tool that makes the claim itself a transferable asset — vesting tools that do exist (DripDropz and similar) lock the position to an address, same as Midnight's portal.

## 5. Revenue model

**Protocol-level fees (the core, recurring revenue)**
- *Creation fee*: a flat fee per stream (e.g. 1–2 ADA), charged regardless of size — simple, predictable, covers small streams.
- *Value-locked fee*: a small percentage (0.1–0.5%) of the total value locked at creation — scales with usage, the same shape Streamflow has already proven projects will pay.
- *Claim fee* (optional, smaller): a tiny fee taken on each claim instead of all at creation — spreads revenue over the stream's life rather than front-loading it.

**Integration / B2B fees (where the real money is)**
- *Launchpad integration fee*: a flat licensing fee or revenue-share with launchpads that adopt Trickle as their default vesting primitive for every project they list — one deal, many streams.
- *White-label / enterprise deployment*: DAOs or protocols that want their own branded instance (custom domain, custom treasury address, no Trickle branding) pay a setup plus ongoing fee.
- *API/SDK access tier*: projects that want to create streams programmatically, not through the UI, pay for API access beyond a free tier.

**Secondary-market fees (the differentiator, longer-term)**
- *Marketplace listing/sale fee*: a cut (1–2%) when a receipt is sold through an integrated marketplace — a feature competitors without transferable receipts structurally cannot offer.
- *Marketplace partnership revenue-share*: integrate with an existing marketplace instead of building one, and take a referral/revenue-share cut on Trickle-minted receipts sold there.

**Ecosystem / non-dilutive funding (early-stage, funds development, not the product)**
- *Catalyst / Cardano Foundation grants* — justified because the core vesting logic sits on an open, audited library (ContractsLibrary) and benefits the ecosystem broadly, not just Trickle's own usage.
- *Partnership grants* from launchpads/DAOs who want vesting infra to exist and are willing to co-fund it for priority integration.

Near-term priority: protocol fees (#1) prove the model and are easy to demo; launchpad integration (#2) is where Streamflow's actual revenue comes from and is the most credible answer to "how do we make money"; the marketplace fee (#3) is worth naming even before it's built, since it's a lever that needs transferable receipts in the first place.

## 6. Honest risks

- **Cardano DeFi is small.** Total addressable usage is a fraction of what Solana/EVM vesting tools see — the Streamflow numbers above are not a direct read-across.
- **Vesting tooling already exists on Cardano** (DripDropz and others). Our differentiation is specifically transferability — if that turns out not to matter to projects in practice (unlike Sablier's Ethereum/Solana user base), the product has no edge left.
- **No real usage data yet.** Everything above is deployed and demoed on preprod, not mainnet with paying customers — the 37%/Streamflow numbers are evidence the *model* works elsewhere, not proof it will work for Trickle specifically.

## 7. Next steps

Beyond the business case, the project itself demonstrates `cardano-init` composition, real-world use of `contracts-library-aiken`, Yaci DevKit integration testing, and a live preprod deployment — while documenting the real ecosystem friction hit along the way (Mesh's CBOR concurrency hazard, Koios's CORS/data gaps, the `publish` registration `withdraw-0` needs, the execution-memory batch limit) rather than hiding it.

- **Native token (CNT) support in the UI.** The on-chain validator and `trickle-off-chain` already support an arbitrary asset bundle per stream — only the frontend restricts display/claim to ada. Wiring up asset selection and multi-asset display makes the core use case (project token vesting, launchpad allocations, payroll in stablecoins) real end-to-end, not just on-chain-capable.
- **Receipt verification / "buyer inspector" view.** Since receipts are meant to be traded, a page where a buyer pastes a receipt's policy+asset (or `sid`) to see its canonical datum, authentic remaining value, and recovery time turns the existing lookalike protection (spec §2.5) into something a buyer can actually see and trust before paying — the security work becomes a visible product feature, not just an invariant in the code.
- **On-chain fee + receipt burning.** Moving the fee check into `trickle.mint` itself (via the library's own settings validator) closes the frontend-only bypass; adding `Burn` support after a stream is exhausted lets holders reclaim the ~1.5 ADA locked in a spent receipt NFT instead of leaving it stranded.
- **Tranches / cliffs**, since pure linear vesting doesn't match every real-world schedule (Midnight's own NIGHT unlock, for instance, is tranche-based, not linear) — and a lightweight indexer to replace the current global `fetchCollectionAssets`-style scan, removing the pagination/rate-limit ceiling that scan hits as stream count grows.
- **Marketplace integration** for listing and selling receipts directly, rather than relying on a manual wallet-to-wallet transfer as the only way to realize liquidity.
