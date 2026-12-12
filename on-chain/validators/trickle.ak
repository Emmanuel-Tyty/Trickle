//// The `trickle` multi-validator: `mint` (this piece) and `withdraw` (next
//// piece) share one script hash `H`. See spec/trickle.md §2.

use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Credential, Script, VerificationKey, from_verification_key}
use cardano/assets.{PolicyId, from_asset, from_lovelace, merge}
use cardano/certificate.{
  Certificate, RegisterCredential, UnregisterCredential,
}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use contracts_library/withdraw_zero.{accept_registration}
use helpers.{mock_input, mock_output_reference, test_policy_id}
use trickle/mint
use trickle/sid
use trickle/stream
use trickle/vesting as trickle_vesting
use trickle/withdraw

/// Redeemer for `trickle.mint`. `Burn` is cut from this hackathon's scope
/// (spec §2.3, §7) — its branch fails unconditionally rather than half
/// implementing an untested path.
pub type MintAction {
  Create { seed: OutputReference }
  Burn
}

/// Redeemer for `trickle.withdraw`. No fields — spec §2.4.
pub type WithdrawAction {
  Claim
}

validator trickle {
  mint(redeemer: MintAction, policy_id: PolicyId, tx: Transaction) {
    when redeemer is {
      Create { seed } -> {
        let Transaction { inputs, outputs, mint: minted, .. } = tx
        let n = minted |> assets.tokens(policy_id) |> dict.size()
        let expected = mint.expected_sids(seed, n)
        let beneficiary = Script(policy_id)

        // M1, M2
        n >= 1 && mint.seed_is_spent(inputs, seed) && mint.mint_matches_expected(
          minted,
          policy_id,
          expected,
        ) && list.all(
          // M3–M9, one `sid` at a time.
          expected,
          fn(sid) { stream.stream_output_well_formed(outputs, sid, beneficiary) },
        )
      }
      Burn -> fail
    }
  }

  withdraw(redeemer: WithdrawAction, account: Credential, tx: Transaction) {
    let Claim = redeemer
    expect Script(own_hash) = account
    withdraw.satisfied(tx.inputs, Script(own_hash), own_hash)
  }

  // Required before `Script(H)`'s stake credential can ever be registered:
  // the withdraw-0 convention needs a one-time `RegisterCredential`
  // certificate, which triggers this script's `publish` purpose (spec
  // §4.5 step 2). Reused verbatim from the library's own
  // `contracts_library/withdraw_zero.ak` — refuses every other certificate
  // so the credential, once registered, can never be deregistered (no
  // certificate ever removes it, so no claim can ever be broken by losing
  // registration).
  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------
// These prove the wiring (M1–M9 together, through the validator's own
// `mint` entry point). Each individual check already has its own unit
// tests in `trickle/mint.test` and `trickle/stream.test`.

const locker: ByteArray =
  #"5555555555555555555555555555555555555555555555555555555b"

fn stream_output(this_sid: ByteArray, total: Int) -> Output {
  Output {
    address: trickle_vesting.stream_address(this_sid),
    value: from_lovelace(total),
    datum: InlineDatum(
      VestingDatum {
        beneficiary: Script(test_policy_id),
        locker: VerificationKey(locker),
        vesting: [VestedAsset { policy: "", name: "", total }],
        start_time: 1000,
        end_time: 2000,
        recovery_time: 3000,
      },
    ),
    reference_script: None,
  }
}

test success_mint_single_stream() {
  let seed = mock_output_reference(0)
  let this_sid = sid.derive(seed, 0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [mock_input(seed)],
      mint: from_asset(test_policy_id, this_sid, 1),
      outputs: [stream_output(this_sid, 100)],
    }
  trickle.mint(Create { seed }, test_policy_id, tx)
}

test success_mint_batch_of_three() {
  let seed = mock_output_reference(0)
  let sid_0 = sid.derive(seed, 0)
  let sid_1 = sid.derive(seed, 1)
  let sid_2 = sid.derive(seed, 2)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [mock_input(seed)],
      mint: from_asset(test_policy_id, sid_0, 1)
        |> merge(from_asset(test_policy_id, sid_1, 1))
        |> merge(from_asset(test_policy_id, sid_2, 1)),
      outputs: [
        stream_output(sid_0, 100), stream_output(sid_1, 200),
        stream_output(sid_2, 300),
      ],
    }
  trickle.mint(Create { seed }, test_policy_id, tx)
}

test fail_seed_not_spent() fail {
  let seed = mock_output_reference(0)
  let this_sid = sid.derive(seed, 0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [mock_input(mock_output_reference(1))],
      mint: from_asset(test_policy_id, this_sid, 1),
      outputs: [stream_output(this_sid, 100)],
    }
  trickle.mint(Create { seed }, test_policy_id, tx)
}

test fail_missing_stream_output() fail {
  let seed = mock_output_reference(0)
  let this_sid = sid.derive(seed, 0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [mock_input(seed)],
      mint: from_asset(test_policy_id, this_sid, 1),
      outputs: [],
    }
  trickle.mint(Create { seed }, test_policy_id, tx)
}

test fail_no_tokens_minted() fail {
  let seed = mock_output_reference(0)
  let tx = Transaction { ..placeholder, inputs: [mock_input(seed)] }
  trickle.mint(Create { seed }, test_policy_id, tx)
}

test fail_burn_redeemer_always_fails() fail {
  let tx = placeholder
  trickle.mint(Burn, test_policy_id, tx)
}

// ---------------------------------------------------------------- withdraw
// These prove the wiring through `trickle.withdraw`'s own entry point; the
// W1/W2 edge cases already have unit tests in `trickle/withdraw.test`.

fn stream_input(this_sid: ByteArray) -> Input {
  Input {
    output_reference: mock_output_reference(0),
    output: stream_output(this_sid, 100),
  }
}

fn receipt_input(this_sid: ByteArray) -> Input {
  Input {
    output_reference: mock_output_reference(1),
    output: Output {
      address: from_verification_key(
        #"00000000000000000000000000000000000000000000000000000000",
      ),
      value: from_asset(test_policy_id, this_sid, 1),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

test success_claim_with_matching_receipt() {
  let this_sid = sid.derive(mock_output_reference(0), 0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(this_sid), receipt_input(this_sid)],
    }
  trickle.withdraw(Claim, Script(test_policy_id), tx)
}

test fail_claim_without_receipt() fail {
  let this_sid = sid.derive(mock_output_reference(0), 0)
  let tx = Transaction { ..placeholder, inputs: [stream_input(this_sid)] }
  trickle.withdraw(Claim, Script(test_policy_id), tx)
}

test fail_claim_with_key_account() fail {
  let this_sid = sid.derive(mock_output_reference(0), 0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [stream_input(this_sid), receipt_input(this_sid)],
    }
  trickle.withdraw(Claim, VerificationKey(test_policy_id), tx)
}

// ----------------------------------------------------------------- publish
// Caught by the devnet e2e test, not by `aiken check`: without this
// handler, `trickle` had no `publish` entry point at all, so registering
// `Script(H)`'s stake credential hit the catch-all `else` and failed
// unconditionally. `aiken check` never exercises the `publish` purpose, so
// these tests exist specifically to make that failure mode visible here
// too, not only on a live devnet.

test success_register_credential() {
  trickle.publish(
    Void,
    RegisterCredential { credential: Script(test_policy_id), deposit: Never },
    placeholder,
  )
}

test fail_unregister_credential() fail {
  trickle.publish(
    Void,
    UnregisterCredential { credential: Script(test_policy_id), refund: Never },
    placeholder,
  )
}
