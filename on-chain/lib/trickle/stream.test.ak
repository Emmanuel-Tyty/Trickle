//// Tests for `trickle/stream`'s M3–M9 checks.

use aiken/fuzz
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{Assets, from_asset, from_lovelace, merge}
use cardano/transaction.{InlineDatum, NoDatum, Output}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use trickle/stream
use trickle/vesting

const sid: ByteArray =
  #"1111111111111111111111111111111111111111111111111111111b"

const h: ByteArray =
  #"2222222222222222222222222222222222222222222222222222222b"

const other_h: ByteArray =
  #"3333333333333333333333333333333333333333333333333333333b"

const token_policy: ByteArray =
  #"4444444444444444444444444444444444444444444444444444444b"

const beneficiary: Credential = Script(h)

fn good_datum() -> VestingDatum {
  VestingDatum {
    beneficiary: Script(h),
    locker: VerificationKey(
      #"5555555555555555555555555555555555555555555555555555555b",
    ),
    vesting: [VestedAsset { policy: "", name: "", total: 100 }],
    start_time: 1000,
    end_time: 2000,
    recovery_time: 3000,
  }
}

fn output_at_sid(datum: VestingDatum, value: Assets) -> Output {
  Output {
    address: vesting.stream_address(sid),
    value,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

test ok_well_formed_single_asset_stream() {
  let output = output_at_sid(good_datum(), from_lovelace(100))
  stream.stream_output_well_formed([output], sid, beneficiary)
}

test ok_well_formed_with_extra_min_ada() {
  // Ada above the listed total is allowed (min-ada floor, spec §1.3 L3) —
  // mint only has to guarantee the *listed* totals are met.
  let output = output_at_sid(good_datum(), from_lovelace(1_500_000))
  stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_no_output_at_sid() {
  let elsewhere =
    output_at_sid(good_datum(), from_lovelace(100))
  !stream.stream_output_well_formed(
    [Output { ..elsewhere, address: vesting.stream_address(other_h) }],
    sid,
    beneficiary,
  )
}

test fail_two_outputs_at_sid() {
  let output = output_at_sid(good_datum(), from_lovelace(100))
  !stream.stream_output_well_formed([output, output], sid, beneficiary)
}

test fail_beneficiary_not_h() {
  let datum = VestingDatum { ..good_datum(), beneficiary: Script(other_h) }
  let output = output_at_sid(datum, from_lovelace(100))
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_start_not_before_end() {
  let datum = VestingDatum { ..good_datum(), start_time: 2000, end_time: 2000 }
  let output = output_at_sid(datum, from_lovelace(100))
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_end_not_before_recovery() {
  let datum = VestingDatum { ..good_datum(), end_time: 3000, recovery_time: 3000 }
  let output = output_at_sid(datum, from_lovelace(100))
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_underfunded_output() {
  let output = output_at_sid(good_datum(), from_lovelace(99))
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_unlisted_token_in_output() {
  let value =
    from_lovelace(100) |> merge(from_asset(token_policy, "surprise", 1))
  let output = output_at_sid(good_datum(), value)
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_unsorted_vesting_list() {
  let datum =
    VestingDatum {
      ..good_datum(),
      vesting: [
        VestedAsset { policy: token_policy, name: "b", total: 1 },
        VestedAsset { policy: token_policy, name: "a", total: 1 },
      ],
    }
  let value =
    from_lovelace(100)
      |> merge(from_asset(token_policy, "a", 1))
      |> merge(from_asset(token_policy, "b", 1))
  let output = output_at_sid(datum, value)
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_duplicate_vesting_key() {
  let datum =
    VestingDatum {
      ..good_datum(),
      vesting: [
        VestedAsset { policy: token_policy, name: "a", total: 1 },
        VestedAsset { policy: token_policy, name: "a", total: 1 },
      ],
    }
  let value =
    from_lovelace(100) |> merge(from_asset(token_policy, "a", 2))
  let output = output_at_sid(datum, value)
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_all_totals_zero() {
  let datum = VestingDatum { ..good_datum(), vesting: [] }
  let output = output_at_sid(datum, from_lovelace(100))
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_reference_script_present() {
  let output =
    Output {
      ..output_at_sid(good_datum(), from_lovelace(100)),
      reference_script: Some(h),
    }
  !stream.stream_output_well_formed([output], sid, beneficiary)
}

test fail_datum_hash_not_inline() fail {
  let output =
    Output {
      ..output_at_sid(good_datum(), from_lovelace(100)),
      datum: NoDatum,
    }
  stream.stream_output_well_formed([output], sid, beneficiary)
}

// ------------------------------------------- property: random amount + dates

const schedule_inputs: Fuzzer<(Int, Int, Int, Int)> = {
  let total <- fuzz.and_then(fuzz.int_between(1, 1_000_000_000))
  let start <- fuzz.and_then(fuzz.int_between(-1_000_000, 1_000_000))
  let end <- fuzz.and_then(fuzz.int_between(-1_000_000, 1_000_000))
  let recovery <- fuzz.and_then(fuzz.int_between(-1_000_000, 1_000_000))
  fuzz.constant((total, start, end, recovery))
}

/// A correctly funded, well-formed single-asset stream is accepted for any
/// sampled lovelace amount and any sampled `start`/`end`/`recovery`
/// ordering that actually satisfies `start < end < recovery` (M6) — and
/// rejected whenever that ordering doesn't hold (`start >= end` or
/// `end >= recovery`), regardless of amount. The property ties M6 and the
/// funding check (M8) together across the full sampled range, rather than
/// the handful of fixed values the tests above check individually.
test prop_well_formed_random_amount_and_dates(args via schedule_inputs) {
  let (total, start, end, recovery) = args
  let datum =
    VestingDatum {
      ..good_datum(),
      vesting: [VestedAsset { policy: "", name: "", total }],
      start_time: start,
      end_time: end,
      recovery_time: recovery,
    }
  let output = output_at_sid(datum, from_lovelace(total))
  let well_formed = stream.stream_output_well_formed([output], sid, beneficiary)
  if start < end && end < recovery {
    well_formed
  } else {
    !well_formed
  }
}
