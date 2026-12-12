/**
 * Create one Trickle stream — spec/trickle.md §3.1 (single-row form). Thin
 * wrapper over `createStreamsParts` (create_streams.ts) with one row; see
 * that file for the real logic (bulk is the general case, not the other
 * way around).
 */
import type { PartEntry } from "@meshsdk/core";
import type { VestedAsset } from "@contracts-library/meshjs";

import { createStreamsParts, RECEIPT_MIN_LOVELACE, type StreamSeedUtxo } from "./create_streams.js";

export { RECEIPT_MIN_LOVELACE };
export type { StreamSeedUtxo };

export type CreateStreamParams = {
  /** The one-shot UTxO this stream's `sid` is derived from; must be an input of the tx. */
  seed: StreamSeedUtxo;
  /** Who receives the receipt token. */
  recipientAddress: string;
  /** The sender — the only party who can recover the stream after `recoveryTime`. */
  lockerPubKeyHash: string;
  /** The locked bundle and its totals. */
  vesting: VestedAsset[];
  startTime: number;
  endTime: number;
  /** Defaults to `endTime + 90 days` (spec §3.1). */
  recoveryTime?: number;
  networkId?: 0 | 1;
};

export function createStreamParts(p: CreateStreamParams): PartEntry[] {
  return createStreamsParts({
    seed: p.seed,
    lockerPubKeyHash: p.lockerPubKeyHash,
    networkId: p.networkId,
    rows: [
      {
        recipientAddress: p.recipientAddress,
        vesting: p.vesting,
        startTime: p.startTime,
        endTime: p.endTime,
        recoveryTime: p.recoveryTime,
      },
    ],
  });
}
