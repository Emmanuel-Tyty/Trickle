//// Tests for `trickle/withdraw`'s W1–W2 checks.

use aiken/collection/list
use aiken/fuzz
use cardano/address.{
  Address, Credential, Inline, Script, VerificationKey, from_verification_key,
}
use cardano/assets.{from_asset, from_lovelace}
use cardano/transaction.{InlineDatum, Input, NoDatum, Output, OutputReference}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use trickle/vesting
use trickle/withdraw

const h: ByteArray =
  #"2222222222222222222222222222222222222222222222222222222b"

const other_beneficiary: ByteArray =
  #"3333333333333333333333333333333333333333333333333333333b"

const sid: ByteArray =
  #"1111111111111111111111111111111111111111111111111111111b"

const locker: ByteArray =
  #"5555555555555555555555555555555555555555555555555555555b"

fn beneficiary() -> Credential {
  Script(h)
}

fn stream_input(address: Address, datum_beneficiary: Credential) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: "", output_index: 0 },
    output: Output {
      address,
      value: from_lovelace(100),
      datum: InlineDatum(
        VestingDatum {
          beneficiary: datum_beneficiary,
          locker: VerificationKey(locker),
          vesting: [VestedAsset { policy: "", name: "", total: 100 }],
          start_time: 1000,
          end_time: 2000,
          recovery_time: 3000,
        },
      ),
      reference_script: None,
    },
  }
}

fn receipt_input(sid: ByteArray) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: "", output_index: 1 },
    output: Output {
      address: from_verification_key(
        #"00000000000000000000000000000000000000000000000000000000",
      ),
      value: from_asset(h, sid, 1),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

test ok_claim_with_matching_receipt() {
  let stream = stream_input(vesting.stream_address(sid), beneficiary())
  withdraw.satisfied([stream, receipt_input(sid)], beneficiary(), h)
}

test fail_claim_with_no_receipt() {
  let stream = stream_input(vesting.stream_address(sid), beneficiary())
  !withdraw.satisfied([stream], beneficiary(), h)
}

test fail_claim_with_receipt_for_different_sid() {
  let other_sid: ByteArray =
    #"9999999999999999999999999999999999999999999999999999999b"
  let stream = stream_input(vesting.stream_address(sid), beneficiary())
  !withdraw.satisfied([stream, receipt_input(other_sid)], beneficiary(), h)
}

test fail_two_streams_one_receipt() {
  let other_sid: ByteArray =
    #"9999999999999999999999999999999999999999999999999999999b"
  let stream_a = stream_input(vesting.stream_address(sid), beneficiary())
  let stream_b = stream_input(vesting.stream_address(other_sid), beneficiary())
  !withdraw.satisfied(
    [stream_a, stream_b, receipt_input(sid)],
    beneficiary(),
    h,
  )
}

test ok_same_sid_two_inputs_one_receipt() {
  // The exact-copy-lookalike case (spec §2.5/§4.4.1, I1): two inputs at the
  // *same* sid, byte-identical datum. One receipt legitimately authorizes
  // claiming across both — the check is per-sid, not per-input. The
  // library's own continuation-count rule (not Trickle's concern) is what
  // actually makes `k` identical inputs require `k` continuations.
  let stream_a = stream_input(vesting.stream_address(sid), beneficiary())
  let stream_b = stream_input(vesting.stream_address(sid), beneficiary())
  withdraw.satisfied([stream_a, stream_b, receipt_input(sid)], beneficiary(), h)
}

test ok_two_streams_both_receipts() {
  let other_sid: ByteArray =
    #"9999999999999999999999999999999999999999999999999999999b"
  let stream_a = stream_input(vesting.stream_address(sid), beneficiary())
  let stream_b = stream_input(vesting.stream_address(other_sid), beneficiary())
  withdraw.satisfied(
    [stream_a, stream_b, receipt_input(sid), receipt_input(other_sid)],
    beneficiary(),
    h,
  )
}

test fail_missing_or_non_key_stake_credential() {
  let no_stake_address =
    Address {
      payment_credential: Script(vesting.vesting_script_hash),
      stake_credential: None,
    }
  let stream = stream_input(no_stake_address, beneficiary())
  !withdraw.satisfied([stream, receipt_input(sid)], beneficiary(), h)
}

test fail_script_stake_credential() {
  let script_stake_address =
    Address {
      payment_credential: Script(vesting.vesting_script_hash),
      stake_credential: Some(Inline(Script(sid))),
    }
  let stream = stream_input(script_stake_address, beneficiary())
  !withdraw.satisfied([stream, receipt_input(sid)], beneficiary(), h)
}

test ok_non_trickle_vesting_input_is_ignored() {
  // A real vesting stream, but for a different beneficiary entirely — none
  // of Trickle's business (spec test 22).
  let stream =
    stream_input(vesting.stream_address(sid), Script(other_beneficiary))
  withdraw.satisfied([stream], beneficiary(), h)
}

test ok_non_vesting_input_is_ignored() {
  withdraw.satisfied([receipt_input(sid)], beneficiary(), h)
}

// --------------------------- property: missing receipt, random stream count

const stream_sids: Fuzzer<List<ByteArray>> =
  fuzz.set_between(fuzz.bytearray_between(28, 28), 1, 6)

/// With a random, non-empty set of distinct sids (so no two stream inputs
/// collide), each turned into its own stream input for this beneficiary,
/// and *no* receipt among the transaction's inputs at all — `satisfied`
/// rejects every time, regardless of how many stream inputs there are.
/// W2's receipt-presence check is per-sid, so leaving all of them unmet is
/// the one case that must never pass no matter the count.
test prop_rejects_missing_receipt_for_any_stream_count(sids via stream_sids) {
  let streams =
    list.map(sids, fn(s) { stream_input(vesting.stream_address(s), beneficiary()) })
  !withdraw.satisfied(streams, beneficiary(), h)
}
