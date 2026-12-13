# Trickle — business case

## 1. Problem

Cardano projects with token allocations need vesting, and the people holding those allocations can't move or sell the position while it's locked.

Take Midnight's NIGHT token unlock as a concrete example: four tranches released over 360 days, through a custom one-off claim portal built just for that distribution. Each holder's unclaimed position is stuck to a single address — if they want liquidity before the tranche unlocks, there's no way to sell or transfer it, and if they lose access to that address, the position is gone. Every holder also has to track their own unlock dates and remember to come back and claim. This pattern repeats across any project doing vesting: investor allocations, team grants, launchpad distributions, payroll streams — the position is always non-transferable and the UX is always "build a bespoke portal and hope people remember to check it."

## 2. Product

Trickle turns a vesting schedule into a tradable NFT. Locking tokens once mints a receipt that vests linearly to whoever holds it — sending the receipt sends the unclaimed future of the stream, no custom contract, no re-signing, just a normal wallet-to-wallet or marketplace transfer. Built on [ContractsLibrary](https://github.com/input-output-hk/contracts-library)'s audited linear-vesting primitive, so the core math and fund-safety invariants aren't something we wrote from scratch — Trickle adds the receipt-as-claim-right layer, the batch creation path, and the authenticity checks that make a receipt's claim trustworthy from chain data alone.

## 3. Customers

- **Token projects** running investor or team vesting who want holders to have liquidity without undermining the vesting schedule itself.
- **Launchpads** that need a standard vesting primitive for every project they list, instead of each project building its own portal.
- **DAOs and protocols** paying contributors over time (payroll streams, contributor grants) who want those positions to be sellable, transferable, or usable as collateral.

## 4. Evidence this is a real market

- **Streamflow** (Solana): 1.3M+ users, 40,000+ projects using its vesting/streaming infrastructure. Revenue model is a flat fee plus a percentage of tokens locked — proof that projects will pay a protocol fee for vesting infrastructure rather than build their own.
- **Sablier**: reports that 37% of its streams were transferred at least once — direct evidence that when a vesting position *can* be moved, a meaningful share of holders actually do it. That's the core bet Trickle is making, not a hypothetical.
- **Cardano-specific gap**: no equivalent exists here yet. Vesting tools that do exist (DripDropz and similar) lock the position to an address, same as Midnight's portal — none make the claim itself a transferable asset.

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

Near-term priority: protocol fees (#1) prove the model and are easy to demo; launchpad integration (#2) is where Streamflow's actual revenue comes from and is the most credible answer to "how do we make money"; the marketplace fee (#3) is the differentiator worth naming even before it's built, since it's the one lever competitors can't copy without transferable receipts of their own.

## 6. Honest risks

- **Cardano DeFi is small.** Total addressable usage is a fraction of what Solana/EVM vesting tools see — the Streamflow numbers above are not a direct read-across.
- **Vesting tooling already exists on Cardano** (DripDropz and others). Our differentiation is specifically transferability — if that turns out not to matter to projects in practice (unlike Sablier's Ethereum/Solana user base), the product has no edge left.
- **No real usage data yet.** Everything above is deployed and demoed on preprod, not mainnet with paying customers — the 37%/Streamflow numbers are evidence the *model* works elsewhere, not proof it will work for Trickle specifically.

## 7. Next steps

- **On-chain fee**, enforced via the library's own settings validator (not just an off-chain interface fee) — so the fee can't be skipped by a project calling the contract directly instead of through our frontend.
- **Tranches** (cliff + multiple unlock points), since pure linear vesting doesn't match every real-world schedule (Midnight's own NIGHT unlock, for instance, is tranche-based, not linear).
- **Marketplace integration** for listing and selling receipts directly, rather than relying on a manual wallet-to-wallet transfer as the only way to realize liquidity.
