//// Stream-id derivation. See spec/trickle.md §2.2.
////
//// `sid_i = blake2b_224(domain_tag ++ seed.transaction_id ++ u16_be(seed.output_index) ++ u16_be(i))`
////
//// Must match `off-chain/src/sid.ts` byte for byte (proved with shared test
//// vectors, spec §5.3).

use aiken/crypto.{Blake2b_224, Hash, blake2b_224}
use aiken/primitive/bytearray
use cardano/transaction.{OutputReference}

/// ASCII domain tag — 14 bytes. Separates Trickle's `sid`s from any other
/// use of blake2b_224 over similar-looking inputs.
const domain_tag: ByteArray = "TRICKLE/SID/v1"

/// Derive the `i`-th stream id minted against a one-shot `seed`.
///
/// `seed.output_index` and `i` must each fit in an unsigned 16-bit integer
/// (`0..65535`). `bytearray.from_int_big_endian(_, 2)` halts the program on
/// a value that doesn't fit in 2 bytes — so an out-of-range index fails the
/// transaction outright, never silently truncates or wraps (spec §5.1 test
/// 23).
pub fn derive(seed: OutputReference, i: Int) -> Hash<Blake2b_224, ByteArray> {
  let OutputReference { transaction_id, output_index } = seed
  domain_tag
    |> bytearray.concat(transaction_id)
    |> bytearray.concat(bytearray.from_int_big_endian(output_index, 2))
    |> bytearray.concat(bytearray.from_int_big_endian(i, 2))
    |> blake2b_224()
}
