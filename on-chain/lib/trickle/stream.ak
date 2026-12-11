//// `trickle.mint`'s per-stream-output checks M3–M9. See spec/trickle.md §2.3.

use aiken/collection/list
use cardano/address.{Credential}
use cardano/assets.{ada_policy_id}
use cardano/transaction.{InlineDatum, Output}
use contracts_library/vesting/linear.{bundle_well_formed}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use trickle/vesting

/// M3–M9 for a single `sid`: find its stream output among `outputs`, and
/// check it against `beneficiary` (always `Script(H)` for a Trickle stream,
/// passed in rather than hard-coded so this stays testable without pulling
/// in the real policy id).
pub fn stream_output_well_formed(
  outputs: List<Output>,
  sid: ByteArray,
  beneficiary: Credential,
) -> Bool {
  // M3 — exactly one output at this sid's address.
  let at_address =
    list.filter(
      outputs,
      fn(output) { output.address == vesting.stream_address(sid) },
    )
  when at_address is {
    [output] -> output_well_formed(output, beneficiary)
    _ -> False
  }
}

fn output_well_formed(output: Output, beneficiary: Credential) -> Bool {
  // M4 — an inline datum that decodes to the library's vesting datum.
  expect InlineDatum(data) = output.datum
  expect datum: VestingDatum = data

  // M5 — this stream's beneficiary really is Trickle's own script.
  datum.beneficiary == beneficiary && schedule_well_formed(datum) && bundle_well_formed(
    datum.vesting,
  ) && list.any(datum.vesting, fn(asset) { asset.total > 0 }) && funded_and_clean(
    output,
    datum.vesting,
  ) && output.reference_script == None
}

// M6 — start < end < recovery.
fn schedule_well_formed(datum: VestingDatum) -> Bool {
  datum.start_time < datum.end_time && datum.end_time < datum.recovery_time
}

// M8 — the output holds at least each listed total, and nothing beyond ada
// and the listed assets. Mirrors `is_clean` in the library's `linear.ak`
// (private there), plus the "at least `total`" half that mint — unlike a
// later claim — must check once, up front.
fn funded_and_clean(output: Output, vesting: List<VestedAsset>) -> Bool {
  let holds_every_total =
    list.all(
      vesting,
      fn(asset) {
        assets.quantity_of(output.value, asset.policy, asset.name) >= asset.total
      },
    )
  let holds_nothing_else =
    list.all(
      assets.flatten(output.value),
      fn(entry) {
        let (policy, name, _quantity) = entry
        policy == ada_policy_id || list.any(
          vesting,
          fn(asset) { asset.policy == policy && asset.name == name },
        )
      },
    )
  holds_every_total && holds_nothing_else
}
