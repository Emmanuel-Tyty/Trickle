/**
 * A Trickle stream's `VestingDatum` — spec/trickle.md §1.1, §3.1. Every
 * genuinely new piece here is `beneficiary = Script(H)`; the type itself,
 * its CBOR encoding, and the schedule math are the library's own
 * (`@contracts-library/meshjs`), reused as-is rather than reimplemented.
 */
import type { VestedAsset, VestingDatum } from "@contracts-library/meshjs";
import { sortVestingBundle } from "@contracts-library/meshjs";

import { trickleScriptHash } from "./trickle_blueprint.js";

/** Default recovery window past `endTime`, if the caller doesn't set their own (spec §3.1). */
export const DEFAULT_RECOVERY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

export type StreamTerms = {
  /** The sender — the only party who can recover the stream after `recoveryTime`. */
  lockerPubKeyHash: string;
  /** The locked bundle and its totals. Sorted here; the caller need not pre-sort. */
  vesting: VestedAsset[];
  startTime: number;
  endTime: number;
  /** Defaults to `endTime + DEFAULT_RECOVERY_WINDOW_MS` (spec §3.1). */
  recoveryTime?: number;
};

/**
 * Build a Trickle stream's datum: `beneficiary` is always Trickle's own
 * script (`Script(H)`) — never anything else — so the library's withdraw-0
 * authorization always resolves to `trickle.withdraw` (spec §2.4).
 */
export function streamDatum(terms: StreamTerms): VestingDatum {
  const recoveryTime = terms.recoveryTime ?? terms.endTime + DEFAULT_RECOVERY_WINDOW_MS;
  if (!(terms.startTime < terms.endTime && terms.endTime < recoveryTime)) {
    throw new Error(
      "Invalid schedule: require startTime < endTime < recoveryTime",
    );
  }
  return {
    beneficiary: { kind: "script", hash: trickleScriptHash() },
    locker: { kind: "key", hash: terms.lockerPubKeyHash },
    vesting: sortVestingBundle(terms.vesting),
    startTime: terms.startTime,
    endTime: terms.endTime,
    recoveryTime,
  };
}
