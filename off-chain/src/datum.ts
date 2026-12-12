/**
 * A Trickle stream's `VestingDatum` — spec/trickle.md §1.1, §3.1. Every
 * genuinely new piece here is `beneficiary = Script(H)`; the type itself,
 * its CBOR encoding, and the schedule math are the library's own
 * (`@contracts-library/meshjs`), reused as-is rather than reimplemented.
 */
import type { VestedAsset, VestingDatum } from "@contracts-library/meshjs";
import { sortVestingBundle } from "@contracts-library/meshjs";
import { deserializePlutusData, fromPlutusDataToJson } from "@meshsdk/core-cst";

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

// `fromPlutusDataToJson` returns `constructor`/`int` as `bigint`, not
// `string` or `number` — confirmed directly (a naive string comparison
// against a bigint is always false, caught by testing against a real
// preprod datum: every credential silently decoded as "script").
type PlutusJson =
  | { constructor: bigint; fields: PlutusJson[] }
  | { list: PlutusJson[] }
  | { bytes: string }
  | { int: bigint };

function isConstr(d: PlutusJson): d is { constructor: bigint; fields: PlutusJson[] } {
  return "fields" in d && "constructor" in d;
}

function decodeCredential(d: PlutusJson): VestingDatum["beneficiary"] {
  if (!isConstr(d)) throw new Error("expected a credential constructor");
  const hash = (d.fields[0] as { bytes: string }).bytes;
  return d.constructor === 0n ? { kind: "key", hash } : { kind: "script", hash };
}

function decodeVestedAsset(d: PlutusJson): VestedAsset {
  if (!isConstr(d)) throw new Error("expected a VestedAsset constructor");
  const [policyId, assetName, total] = d.fields as [{ bytes: string }, { bytes: string }, { int: bigint }];
  return { policyId: policyId.bytes, assetName: assetName.bytes, total: total.int };
}

/**
 * The inverse of `vestingDatumToData` / `streamDatum`: decode a canonical
 * datum's raw CBOR (as `read_streams.ts`'s `fetchCanonicalDatum` returns
 * it) back into a `VestingDatum`, for display and for feeding straight
 * into `claimStreamParts`/`recoverStreamParts`.
 */
export function decodeVestingDatum(datumCbor: string): VestingDatum {
  const json = fromPlutusDataToJson(deserializePlutusData(datumCbor)) as PlutusJson;
  if (!isConstr(json) || json.fields.length !== 6) {
    throw new Error("not a well-formed VestingDatum");
  }
  const [beneficiary, locker, vesting, startTime, endTime, recoveryTime] = json.fields;
  return {
    beneficiary: decodeCredential(beneficiary!),
    locker: decodeCredential(locker!),
    vesting: (vesting as { list: PlutusJson[] }).list.map(decodeVestedAsset),
    startTime: Number((startTime as { int: bigint }).int),
    endTime: Number((endTime as { int: bigint }).int),
    recoveryTime: Number((recoveryTime as { int: bigint }).int),
  };
}
