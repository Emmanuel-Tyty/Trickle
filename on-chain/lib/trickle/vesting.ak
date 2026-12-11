//// Facts about the library's `vesting/linear` contract that Trickle depends
//// on, and the address scheme (spec/trickle.md §2.1) that ties a stream's
//// `sid` to where it lives on-chain.

use cardano/address.{Address, Inline, Script, VerificationKey}

/// The linear vesting validator's script hash (its payment credential).
/// This is a **fixed constant**, not something Trickle compiles: the Aiken
/// package `input-output-hk/contracts-library-aiken` ships only the reusable
/// predicates, with no validator entry point of its own. The actual deployed
/// script is pinned in `@contracts-library/meshjs`'s `src/vesting/blueprint.ts`,
/// unparameterised and identical on preview, preprod and mainnet. Confirmed
/// in spec/recon.md §3.
pub const vesting_script_hash: ByteArray =
  #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

/// A stream's address: payment credential `Script(V)`, stake credential
/// `Inline(VerificationKey(sid))`. The library never inspects the stake
/// part (spec §1.3, L4), and only requires it to survive verbatim into
/// every continuation — so this is free for Trickle to repurpose as the
/// stream's id, making a stream findable from its receipt alone, with no
/// indexer.
pub fn stream_address(sid: ByteArray) -> Address {
  Address {
    payment_credential: Script(vesting_script_hash),
    stake_credential: Some(Inline(VerificationKey(sid))),
  }
}

/// Is `address` at the library's vesting script at all? Ignores the stake
/// part entirely — used to tell "not a vesting input, ignore it" apart from
/// "a vesting input with the wrong stake-credential shape, which `withdraw`
/// must still fail on if it's otherwise ours" (spec §2.4, W1).
pub fn is_vesting_address(address: Address) -> Bool {
  address.payment_credential == Script(vesting_script_hash)
}

/// The reverse of `stream_address`: if `address` is a vesting address (its
/// payment credential is `Script(V)`) with an inline key-hash stake
/// credential, return that credential's hash as the candidate `sid`.
/// `None` for any other shape — a bare vesting address, a script stake
/// credential, a pointer address, or an address at a different script
/// entirely.
pub fn candidate_sid(address: Address) -> Option<ByteArray> {
  if address.payment_credential != Script(vesting_script_hash) {
    None
  } else {
    when address.stake_credential is {
      Some(Inline(VerificationKey(sid))) -> Some(sid)
      _ -> None
    }
  }
}
