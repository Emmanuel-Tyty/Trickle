# Trickle — security

These guarantees are backed by tests, not just claims: 58 Aiken checks, 56 off-chain unit tests, and the devnet end-to-end lifecycle. See [Tests](README.md#tests) in the README.

Full protocol spec, invariants, and test coverage: [`spec/trickle.md`](spec/trickle.md) §6–7. This file is the short version, plus a few issues found in review that aren't fixed yet.

## What the protocol guarantees

- **A receipt always corresponds to one real, funded stream.** `sid` is derived on-chain from a spent seed UTxO, so it can only be minted once. The mint handler (`trickle.ak`) checks the stream output is well-formed and fully funded in the same transaction — never a bare token.
- **Only the current receipt holder can claim.** The library's vesting validator checks the claim amount; Trickle's withdraw handler checks the receipt is actually in the transaction's inputs. Moving the receipt moves claim rights completely, with no allowlist and no re-signing by the original sender.
- **Claims never exceed what's vested.** Enforced by the library, not by Trickle.
- **Partial claims can't tamper with the remaining terms.** The continuation datum must stay byte-identical.
- **Only the original locker can recover, and only after `recovery_time`.**
- **Stream authenticity comes from chain data, never from metadata.** Anyone can send ada to a stream's address. Trickle defines the canonical state as the datum from the receipt's own mint transaction. Anything else at that address shows as unverified and is excluded from totals and claim buttons.

## Threats considered

| Threat | Mitigation |
|---|---|
| Forged receipt for an existing stream | `sid` from a spent seed, mintable once |
| Minting without a real, funded stream | mint checks the exact stream output and its funding |
| Malformed stream (bad dates, unsorted assets, extra tokens) | mint validates every field |
| One receipt claiming several streams | per-input `sid` check, unique `sid` per stream |
| Claiming without holding the receipt | withdraw requires the receipt in the tx's own inputs |
| Lookalike output at a stream address | canonical-datum rule — misleading, not theft |
| Forged or misleading CIP-25 metadata | metadata is display-only, never a security input |
| Non-atomic receipt sale (pay off-chain, seller never sends) | out of scope — only sell through an atomic swap |
| `sid` derivation ambiguity | domain-separated, fixed-width encoding, shared Aiken/TS test vectors |
| Frontend on the wrong network | wallet-network guard, refuses mainnet entirely |
| Leaked keys | `.env`/`.env.local` gitignored, deployer key only used by CLI recipes |

## Known, deliberate limitations

- **No cliff.** Vesting is purely linear from `start_time` to `end_time`.
- **No early cancel.** The locker can only recover a stream's remainder after `recovery_time`.
- **Ada in a stream isn't staked.** The stream address's stake credential holds `sid`, not a real staking key.
- **Surplus is sweepable, by design of the library.** Extra ada or tokens beyond a stream's scheduled totals can be swept by whoever claims first.
- **Burning a receipt strands its stream until recovery.** `Burn` is out of scope for this hackathon.

## Issues found in review, not yet fixed

- **"My streams" truncates past 100 streams, and a provider outage can look like zero streams.** The stream-discovery call doesn't follow pagination, and the underlying provider swallows HTTP errors and returns an empty list on failure.
- **A multi-batch create (>20 streams) can race its own seed UTxO.** Submitting one batch and immediately reading UTxOs for the next can pick one the wallet hasn't marked spent yet, failing that batch.
- **Multi-asset streams aren't viewable in the UI.** The validator supports any asset bundle; Claim and My Streams only look at the ada entry.
- **The interface fee isn't enforced on-chain.** Anyone calling the validator directly, bypassing this frontend, skips the fee. See [`BUSINESS.md`](BUSINESS.md) §5 and [`spec/trickle.md`](spec/trickle.md) §8.

## Reporting

This is a hackathon build, unaudited, deployed on preprod only. If you find something not listed here, report it privately via this repo's Security tab → Report a vulnerability. Don't open a public issue.
