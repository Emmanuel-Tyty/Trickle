/**
 * Stream-id derivation. Mirrors `on-chain/lib/trickle/sid.ak` byte for
 * byte — see spec/trickle.md §2.2. Verified against the on-chain
 * implementation with a shared test vector (sid.test.ts).
 *
 *   sid_i = blake2b_224(domain_tag ++ seed.txHash ++ u16_be(seed.outputIndex) ++ u16_be(i))
 */
import { blake2b } from "@meshsdk/core-cst";
import type { TxInput } from "@meshsdk/core";

// ASCII domain tag, 14 bytes — must match the Aiken constant exactly.
const DOMAIN_TAG = Buffer.from("TRICKLE/SID/v1", "ascii").toString("hex");

/**
 * Big-endian, fixed-width 2-byte hex encoding of `n`. Throws for anything
 * outside `0..65535` — mirrors the Aiken side, where
 * `bytearray.from_int_big_endian(n, 2)` halts the program rather than
 * truncating or wrapping (spec §2.2, test 23).
 */
function u16Be(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`sid derivation: ${n} does not fit in an unsigned 16-bit integer (0..65535)`);
  }
  return n.toString(16).padStart(4, "0");
}

/** Derive the `i`-th stream id minted against a one-shot `seed`. */
export function deriveSid(seed: TxInput, i: number): string {
  const message = DOMAIN_TAG + seed.txHash + u16Be(seed.outputIndex) + u16Be(i);
  return blake2b.hash(message, 28);
}
