//// Named attack scenarios against Trickle's own checks (mint M1–M9,
//// withdraw W1–W2) — spec/trickle.md §7. Each test names a concrete
//// exploit attempt and proves it's rejected. Several of these overlap
//// with coverage already in `mint.test.ak`/`stream.test.ak`/
//// `withdraw.test.ak` under more mechanical names; kept here too, under
//// the attack's own name, so the threat model in spec §7 has a direct,
//// readable test to point at.

use cardano/address.{
  Address, Credential, Inline, Script, VerificationKey, from_verification_key,
}
use cardano/assets.{from_asset, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference,
}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use trickle/mint
use trickle/stream
use trickle/vesting
use trickle/withdraw

const h: ByteArray =
  #"2222222222222222222222222222222222222222222222222222222b"

const sid: ByteArray =
  #"1111111111111111111111111111111111111111111111111111111b"

const other_sid: ByteArray =
  #"9999999999999999999999999999999999999999999999999999999b"

const locker: ByteArray =
  #"5555555555555555555555555555555555555555555555555555555b"

fn beneficiary() -> Credential {
  Script(h)
}

fn good_datum() -> VestingDatum {
  VestingDatum {
    beneficiary: beneficiary(),
    locker: VerificationKey(locker),
    vesting: [VestedAsset { policy: "", name: "", total: 100 }],
    start_time: 1000,
    end_time: 2000,
    recovery_time: 3000,
  }
}

fn output_at(address: Address, datum: VestingDatum) -> Output {
  Output {
    address,
    value: from_lovelace(100),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn stream_input_at(address: Address, datum: VestingDatum) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: "", output_index: 0 },
    output: output_at(address, datum),
  }
}

fn receipt_input(unit_sid: ByteArray) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: "", output_index: 1 },
    output: Output {
      address: from_verification_key(
        #"00000000000000000000000000000000000000000000000000000000",
      ),
      value: from_asset(h, unit_sid, 1),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn seed_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    output_index: 0,
  }
}

fn other_input(output_reference: OutputReference) -> Input {
  Input {
    output_reference,
    output: Output {
      address: from_verification_key(
        #"00000000000000000000000000000000000000000000000000000000",
      ),
      value: from_lovelace(5_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

// ---------------------------------------------------------------- attack 1

/// Mint two receipts for one stream output: the mint tries to produce
/// quantity 2 of the one sid a single stream output actually backs, instead
/// of two distinct sids each with their own output. M2 requires every
/// minted name to have quantity exactly 1 — a straight double-mint of the
/// same name is rejected outright, before stream-output count ever matters.
test attack_mint_two_receipts_for_one_stream_output() {
  let seed = seed_ref()
  let expected = mint.expected_sids(seed, 1)
  expect [only_sid] = expected
  let minted = from_asset(h, only_sid, 2)
  !mint.mint_matches_expected(minted, h, expected)
}

// ---------------------------------------------------------------- attack 2

/// Mint a receipt while sending the stream output to a different stake
/// credential than the sid being minted — the payment credential is the
/// real `Script(V)`, but the stake part carries someone else's key instead
/// of `sid`. M3 looks for an output at `sid`'s own canonical address
/// (`Script(V)`, stake = `Inline(VerificationKey(sid))`); an output
/// addressed to any other stake credential simply isn't found there, so the
/// mint fails exactly as if no stream output existed at all.
test attack_mint_receipt_wrong_stake_credential() {
  let wrong_address =
    Address {
      payment_credential: Script(vesting.vesting_script_hash),
      stake_credential: Some(Inline(VerificationKey(other_sid))),
    }
  let output = output_at(wrong_address, good_datum())
  !stream.stream_output_well_formed([output], sid, beneficiary())
}

// ---------------------------------------------------------------- attack 3

/// Claim two streams with one receipt, where the second stream carries the
/// *same* datum fields as the first (same locker, vesting, schedule) but
/// lives under a genuinely different sid. Byte-identical terms don't make
/// it the same stream — W2 checks receipt presence per sid, so a receipt
/// for the first sid only never satisfies the second.
test attack_claim_two_streams_same_datum_different_sid_one_receipt() {
  let stream_a = stream_input_at(vesting.stream_address(sid), good_datum())
  let stream_b =
    stream_input_at(vesting.stream_address(other_sid), good_datum())
  !withdraw.satisfied(
    [stream_a, stream_b, receipt_input(sid)],
    beneficiary(),
    h,
  )
}

// ---------------------------------------------------------------- attack 4

/// Claim with the matching receipt sitting in a reference input instead of
/// a real (spent) input. `withdraw.satisfied` only ever receives the
/// transaction's actual inputs — a reference input, by construction, never
/// reaches it — so this is indistinguishable on-chain from holding no
/// receipt at all, and W2 rejects it the same way.
test attack_claim_receipt_only_in_reference_input() {
  let stream = stream_input_at(vesting.stream_address(sid), good_datum())
  // The receipt exists (e.g. as a reference input elsewhere in the tx) but
  // is deliberately left out of the list passed to `satisfied` — modelling
  // exactly what the validator itself would see, since it only ever calls
  // this with `transaction.inputs`, never `reference_inputs`.
  !withdraw.satisfied([stream], beneficiary(), h)
}

// ---------------------------------------------------------------- attack 5

/// Mint using a seed that's only a reference input, never actually spent.
/// M1 requires the seed to be a real input of the transaction — an
/// unspent reference to it doesn't prove uniqueness (the same UTxO could
/// back another mint later), so it must fail.
test attack_mint_seed_as_reference_input_not_spent() {
  let seed = seed_ref()
  // `seed` is deliberately absent from this input list — standing in for
  // "only referenced, never spent."
  !mint.seed_is_spent([other_input(OutputReference { transaction_id: "", output_index: 9 })], seed)
}
