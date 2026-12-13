//// Tests for `trickle/sid`. See spec/trickle.md §5.1 tests 23–24.

use aiken/fuzz
use aiken/primitive/bytearray
use cardano/transaction.{OutputReference}
use trickle/sid

const tx_id: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

fn seed(output_index: Int) -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index }
}

test derive_is_28_bytes() {
  bytearray.length(sid.derive(seed(0), 0)) == 28
}

test fail_output_index_above_65535() fail {
  expect _ = sid.derive(seed(65536), 0)
  True
}

test fail_i_above_65535() fail {
  expect _ = sid.derive(seed(0), 65536)
  True
}

test ok_output_index_and_i_at_65535() {
  bytearray.length(sid.derive(seed(65535), 65535)) == 28
}

// -------------------------------------------------------- property: no collisions

const inputs: Fuzzer<(ByteArray, Int, ByteArray, Int)> = {
  let tx_a <- fuzz.and_then(fuzz.bytearray_between(32, 32))
  let idx_a <- fuzz.and_then(fuzz.int_between(0, 65535))
  let tx_b <- fuzz.and_then(fuzz.bytearray_between(32, 32))
  let idx_b <- fuzz.and_then(fuzz.int_between(0, 65535))
  fuzz.constant((tx_a, idx_a, tx_b, idx_b))
}

/// Two distinct `(seed, i)` pairs never derive the same `sid`, across
/// sampled 32-byte transaction ids, output indices and mint positions.
test prop_sid_derivation_never_collides(args via inputs) {
  let (tx_a, idx_a, tx_b, idx_b) = args
  let seed_a = OutputReference { transaction_id: tx_a, output_index: idx_a }
  let seed_b = OutputReference { transaction_id: tx_b, output_index: idx_b }
  if seed_a == seed_b {
    // Same seed: only distinct `i`s are meaningful to compare.
    True
  } else {
    sid.derive(seed_a, 0) != sid.derive(seed_b, 0)
  }
}

// ------------------------------------------- property: full (seed, i) pairs

const full_pair_inputs: Fuzzer<(ByteArray, Int, Int, ByteArray, Int, Int)> = {
  let tx_a <- fuzz.and_then(fuzz.bytearray_between(32, 32))
  let idx_a <- fuzz.and_then(fuzz.int_between(0, 65535))
  let i_a <- fuzz.and_then(fuzz.int_between(0, 65535))
  let tx_b <- fuzz.and_then(fuzz.bytearray_between(32, 32))
  let idx_b <- fuzz.and_then(fuzz.int_between(0, 65535))
  let i_b <- fuzz.and_then(fuzz.int_between(0, 65535))
  fuzz.constant((tx_a, idx_a, i_a, tx_b, idx_b, i_b))
}

/// The general case the test above only partially covers (it always
/// compares at `i = 0`): two `(seed, i)` pairs, with both halves sampled
/// independently — different seeds at any `i`, or the *same* seed at
/// different `i`s — never derive the same `sid` unless the whole pair is
/// identical.
test prop_sid_derivation_never_collides_full_pair(args via full_pair_inputs) {
  let (tx_a, idx_a, i_a, tx_b, idx_b, i_b) = args
  let seed_a = OutputReference { transaction_id: tx_a, output_index: idx_a }
  let seed_b = OutputReference { transaction_id: tx_b, output_index: idx_b }
  if seed_a == seed_b && i_a == i_b {
    True
  } else {
    sid.derive(seed_a, i_a) != sid.derive(seed_b, i_b)
  }
}
