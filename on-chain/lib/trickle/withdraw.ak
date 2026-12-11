//// `trickle.withdraw`'s `Claim` checks W1–W2. See spec/trickle.md §2.4.

use aiken/collection/list
use cardano/address.{Credential}
use cardano/assets.{PolicyId, quantity_of}
use cardano/transaction.{InlineDatum, Input}
use contracts_library/vesting/types.{VestingDatum}
use trickle/vesting

/// For every input at the library's vesting script whose inline datum's
/// `beneficiary` is `beneficiary` (always `Script(H)` for a real Trickle
/// stream): its stake credential must carry its own `sid` (W1), and the
/// transaction's own inputs must hold at least one unit of `(policy_id,
/// sid)` (W2). Inputs that aren't at the vesting script, or are but belong
/// to a different beneficiary, are **ignored**, not rejected (spec test
/// 22) — that's the library's or that other beneficiary's problem, not
/// Trickle's.
pub fn satisfied(
  inputs: List<Input>,
  beneficiary: Credential,
  policy_id: PolicyId,
) -> Bool {
  list.all(inputs, fn(input) { input_satisfied(inputs, input, beneficiary, policy_id) })
}

fn input_satisfied(
  all_inputs: List<Input>,
  input: Input,
  beneficiary: Credential,
  policy_id: PolicyId,
) -> Bool {
  let output = input.output
  if !vesting.is_vesting_address(output.address) {
    // Not a vesting input at all — nothing to do with Trickle.
    True
  } else {
    when output.datum is {
      InlineDatum(data) -> {
        expect datum: VestingDatum = data
        if datum.beneficiary != beneficiary {
          // A real vesting stream, just not one of ours (spec test 22).
          True
        } else {
          // W1 — must carry its own sid, else fail outright.
          when vesting.candidate_sid(output.address) is {
            Some(sid) -> receipt_present(all_inputs, policy_id, sid)
            None -> False
          }
        }
      }
      // A datum-hash vesting input can never be claimed by the library
      // anyway (its own claim path requires an inline datum); Trickle has
      // nothing extra to say about it either way.
      _ -> True
    }
  }
}

// W2 — some input in the transaction holds at least 1 unit of this sid's
// receipt. Summed across inputs rather than found in one, in case a wallet
// happens to split it (the token itself only ever has quantity 1 in
// existence, so in practice this is "found in exactly one input").
fn receipt_present(
  inputs: List<Input>,
  policy_id: PolicyId,
  sid: ByteArray,
) -> Bool {
  list.any(
    inputs,
    fn(input) { quantity_of(input.output.value, policy_id, sid) >= 1 },
  )
}
