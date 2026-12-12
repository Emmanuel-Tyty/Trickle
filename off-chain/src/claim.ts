/**
 * Claim the vested portion of a Trickle stream — spec/trickle.md §3.2.
 * Reuses the library's own `claimParts` verbatim for the vesting side
 * (continuation math, validity range); Trickle only adds the receipt input
 * (W2) and the withdraw-0 authorizer that invokes `trickle.withdraw` (W1).
 */
import { mConStr0, type PartEntry, spend, type UTxO } from "@meshsdk/core";
import { claimParts, type VestingDatum } from "@contracts-library/meshjs";

import { trickleScript } from "./trickle_blueprint.js";

export type ClaimStreamParams = {
  /** The stream's own UTxO, at the address its `sid` derives. */
  vestingUtxo: UTxO;
  /** The datum it was locked with (spec §2.5: must be the canonical datum). */
  datum: VestingDatum;
  /** The holder's wallet UTxO carrying the matching receipt — spent to prove ownership (W2). */
  receiptUtxo: UTxO;
  /** Validity-range lower bound, POSIX ms — the on-chain "now" vested amount is computed at. */
  validFrom: number;
  minUtxoLovelace?: bigint;
};

/**
 * `Claim` — `trickle.ak`'s `WithdrawAction`'s only constructor, CBOR
 * `d87980`. Happens to equal `ScriptAuthorizer`'s own default redeemer
 * (unit), but spelled out explicitly rather than relying on that default
 * holding forever.
 */
const CLAIM_REDEEMER = mConStr0([]);

export function claimStreamParts(p: ClaimStreamParams): PartEntry[] {
  return [
    // Proves receipt ownership (W2): guarantees the receipt is actually
    // spent, rather than hoping the payer's automatic UTxO selection
    // happens to include it.
    spend.pubKey({ utxo: p.receiptUtxo }),
    ...claimParts({
      vestingUtxo: p.vestingUtxo,
      datum: p.datum,
      validFrom: p.validFrom,
      minUtxoLovelace: p.minUtxoLovelace,
      authorizer: {
        scriptCbor: trickleScript().code,
        redeemer: CLAIM_REDEEMER,
      },
    }),
  ];
}
