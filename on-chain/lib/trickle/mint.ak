//// `trickle.mint`'s `Create` checks M1–M2. See spec/trickle.md §2.3.
//// M3–M9 (the per-stream-output checks) come next.

use aiken/collection/dict
use aiken/collection/list
use cardano/assets.{Assets, PolicyId}
use cardano/transaction.{Input, OutputReference}
use trickle/sid

/// M1 — the one-shot `seed` is actually spent in this transaction.
pub fn seed_is_spent(inputs: List<Input>, seed: OutputReference) -> Bool {
  list.any(inputs, fn(input) { input.output_reference == seed })
}

/// The `sid`s this `Create` is expected to mint: `sid_0 .. sid_(n-1)`,
/// derived from `seed`. Distinct by the property proved in
/// `trickle/sid.test` (`prop_sid_derivation_never_collides`).
pub fn expected_sids(seed: OutputReference, n: Int) -> List<ByteArray> {
  list.map(list.range(0, n - 1), fn(i) { sid.derive(seed, i) })
}

/// M2 — every token minted under `policy_id` has quantity exactly 1, and the
/// set of names minted is exactly `expected` (which must itself have no
/// duplicates — true for `expected_sids`, since distinct `i`s never
/// collide). `dict.to_pairs` already rules out a name appearing twice on
/// the minted side, so matching both directions by length plus membership
/// is enough to prove set equality.
pub fn mint_matches_expected(
  mint: Assets,
  policy_id: PolicyId,
  expected: List<ByteArray>,
) -> Bool {
  let minted = mint |> assets.tokens(policy_id) |> dict.to_pairs()
  list.length(minted) == list.length(expected) && list.all(
    minted,
    fn(entry) {
      let Pair(name, quantity) = entry
      quantity == 1 && list.has(expected, name)
    },
  )
}
