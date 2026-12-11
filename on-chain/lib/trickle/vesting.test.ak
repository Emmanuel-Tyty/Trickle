//// Tests for `trickle/vesting`'s address helpers.

use cardano/address.{Address, Inline, Script, VerificationKey}
use trickle/vesting

const sid: ByteArray =
  #"1111111111111111111111111111111111111111111111111111111b"

test stream_address_roundtrips_through_candidate_sid() {
  vesting.candidate_sid(vesting.stream_address(sid)) == Some(sid)
}

test candidate_sid_none_for_wrong_script() {
  let wrong_script_address =
    Address {
      payment_credential: Script(#"00000000000000000000000000000000000000000000000000000000"),
      stake_credential: Some(Inline(VerificationKey(sid))),
    }
  vesting.candidate_sid(wrong_script_address) == None
}

test candidate_sid_none_for_missing_stake_credential() {
  let bare_address =
    Address {
      payment_credential: Script(vesting.vesting_script_hash),
      stake_credential: None,
    }
  vesting.candidate_sid(bare_address) == None
}

test candidate_sid_none_for_script_stake_credential() {
  let script_stake_address =
    Address {
      payment_credential: Script(vesting.vesting_script_hash),
      stake_credential: Some(Inline(Script(sid))),
    }
  vesting.candidate_sid(script_stake_address) == None
}
