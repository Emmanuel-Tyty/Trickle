/**
 * Recover a stream's remainder after `recoveryTime` — spec/trickle.md §3.3.
 * `locker` is always a key credential for a Trickle stream (`datum.ts`), so
 * this is the library's own `cancelParts`, completely unmodified: Trickle's
 * script never participates in `Cancel` at all — the library's own
 * key-signature check is the whole story.
 */
import type { PartEntry, UTxO } from "@meshsdk/core";
import { cancelParts, type VestingDatum } from "@contracts-library/meshjs";

export type RecoverStreamParams = {
  /** The stream's own UTxO. */
  vestingUtxo: UTxO;
  /** The datum it was locked with (spec §2.5: must be the canonical datum). */
  datum: VestingDatum;
  /** Validity-range lower bound, POSIX ms; must be strictly after `datum.recoveryTime`. */
  validFrom: number;
};

export function recoverStreamParts(p: RecoverStreamParams): PartEntry[] {
  return cancelParts({
    vestingUtxo: p.vestingUtxo,
    datum: p.datum,
    validFrom: p.validFrom,
  });
}
