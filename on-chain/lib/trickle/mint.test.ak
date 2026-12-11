//// Tests for `trickle/mint`'s M1–M2 checks.

use cardano/address
use cardano/assets.{from_asset, merge, zero}
use cardano/transaction.{Input, NoDatum, Output, OutputReference}
use trickle/mint
use trickle/sid

const policy_id: ByteArray =
  #"00000000000000000000000000000000000000000000000000000000"

fn output_ref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    output_index: index,
  }
}

fn dummy_input(output_reference: OutputReference) -> Input {
  Input {
    output_reference,
    output: Output {
      address: address.from_verification_key(
        #"00000000000000000000000000000000000000000000000000000000",
      ),
      value: zero,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

// --------------------------------------------------------------------- M1

test seed_is_spent_true_when_present() {
  let seed = output_ref(0)
  mint.seed_is_spent([dummy_input(seed), dummy_input(output_ref(1))], seed)
}

test seed_is_spent_false_when_absent() {
  !mint.seed_is_spent([dummy_input(output_ref(1))], output_ref(0))
}

// --------------------------------------------------------------- expected_sids

test expected_sids_has_n_entries() {
  let seed = output_ref(0)
  let sids = mint.expected_sids(seed, 3)
  sids == [sid.derive(seed, 0), sid.derive(seed, 1), sid.derive(seed, 2)]
}

// ------------------------------------------------------------------------ M2

test mint_matches_expected_single_stream() {
  let seed = output_ref(0)
  let expected = mint.expected_sids(seed, 1)
  expect [only_sid] = expected
  let minted = from_asset(policy_id, only_sid, 1)
  mint.mint_matches_expected(minted, policy_id, expected)
}

test mint_matches_expected_batch_of_three() {
  let seed = output_ref(0)
  let expected = mint.expected_sids(seed, 3)
  expect [a, b, c] = expected
  let minted =
    from_asset(policy_id, a, 1)
      |> merge(from_asset(policy_id, b, 1))
      |> merge(from_asset(policy_id, c, 1))
  mint.mint_matches_expected(minted, policy_id, expected)
}

test fail_mint_matches_expected_wrong_quantity() {
  let seed = output_ref(0)
  let expected = mint.expected_sids(seed, 1)
  expect [only_sid] = expected
  let minted = from_asset(policy_id, only_sid, 2)
  !mint.mint_matches_expected(minted, policy_id, expected)
}

test fail_mint_matches_expected_extra_token() {
  let seed = output_ref(0)
  let expected = mint.expected_sids(seed, 1)
  expect [only_sid] = expected
  let minted =
    from_asset(policy_id, only_sid, 1)
      |> merge(from_asset(policy_id, #"ff", 1))
  !mint.mint_matches_expected(minted, policy_id, expected)
}

test fail_mint_matches_expected_missing_one() {
  let seed = output_ref(0)
  let expected = mint.expected_sids(seed, 2)
  expect [a, _b] = expected
  let minted = from_asset(policy_id, a, 1)
  !mint.mint_matches_expected(minted, policy_id, expected)
}

test fail_mint_matches_expected_non_derived_name() {
  let seed = output_ref(0)
  let expected = mint.expected_sids(seed, 1)
  let minted = from_asset(policy_id, #"ff", 1)
  !mint.mint_matches_expected(minted, policy_id, expected)
}
