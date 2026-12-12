/**
 * Create one Trickle stream — spec/trickle.md §3.1 (single-row form; the
 * batch/CSV wrapper is a later piece). One transaction: spend the seed,
 * mint its receipt under `H` with `Create{seed}`, fund the stream (reusing
 * the library's own `lockParts` verbatim), and send the receipt to its
 * recipient.
 */
import { type Data, mConStr0, mOutputReference, mint, output, spend, type PartEntry, type TxInput, type UTxO } from "@meshsdk/core";
import { lockParts, type VestedAsset } from "@contracts-library/meshjs";

import { streamDatum } from "./datum.js";
import { deriveSid } from "./sid.js";
import { streamAddress } from "./stream_address.js";
import { trickleScript, trickleScriptHash } from "./trickle_blueprint.js";

/** Min-ada floor for the plain output sending the receipt token (spec §3.1). */
export const RECEIPT_MIN_LOVELACE = 1_500_000n;

/**
 * A seed UTxO in whichever shape Mesh hands it back: the nested `UTxO`
 * (`{ input, output }`, e.g. from `fetchAddressUTxOs`) or the builder's own
 * flat `Utxo` (`{ txHash, outputIndex, address, value, ... }`, e.g. from
 * `TxBuilder.readPayer`). `spend.pubKey` already accepts either; only the
 * `sid`/redeemer derivation below needs to know which one it got.
 */
export type SeedUtxo = UTxO | (TxInput & Record<string, unknown>);

function isNestedUtxo(seed: SeedUtxo): seed is UTxO {
  return "input" in seed;
}

function seedRef(seed: SeedUtxo): TxInput {
  return isNestedUtxo(seed) ? seed.input : seed;
}

export type CreateStreamParams = {
  /** The one-shot UTxO this stream's `sid` is derived from; must be an input of the tx. */
  seed: SeedUtxo;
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

/**
 * `Create { seed }` — constructor index 0 (first-declared variant) of
 * `trickle.ak`'s `MintAction`, carrying the seed as an `OutputReference`.
 */
function createRedeemer(seed: TxInput): Data {
  return mConStr0([mOutputReference(seed.txHash, seed.outputIndex)]);
}

/**
 * The parts of a single-stream creation transaction. Build with a Mesh
 * `TxBuilder` (`txBuilder.build(createStreamParts({ ... }), { payer })`);
 * the payer must select `seed` among its inputs (or `seed` can be passed
 * and selected explicitly), since the mint's `sid` depends on it being
 * spent.
 */
export function createStreamParts(p: CreateStreamParams): PartEntry[] {
  const ref = seedRef(p.seed);
  const sid = deriveSid(ref, 0);
  const h = trickleScriptHash();
  const datum = streamDatum({
    lockerPubKeyHash: p.lockerPubKeyHash,
    vesting: p.vesting,
    startTime: p.startTime,
    endTime: p.endTime,
    recoveryTime: p.recoveryTime,
  });

  const networkId = p.networkId ?? 0;

  // `lockParts` builds its output at the library's own bare
  // `vestingScriptAddress` — payment credential only, since the library has
  // no notion of `sid`. The stake part (`Inline(VerificationKey(sid))`) is
  // entirely Trickle's own addition (spec §2.1), so it's patched in after
  // the fact rather than asking `lockParts` to know about it. Everything
  // else about the output (value coverage, datum encoding) is still the
  // library's own logic, run unmodified inside `lockParts`.
  const [lockPart] = lockParts({ datum, networkId }) as {
    kind: "output";
    output: { address: string; amount: unknown; datum?: unknown };
  }[];
  const streamOutputPart: PartEntry = {
    ...lockPart,
    output: { ...lockPart.output, address: streamAddress(sid, networkId) },
  } as unknown as PartEntry;

  return [
    spend.pubKey({ utxo: p.seed }),
    mint.plutus({
      script: trickleScript(),
      redeemer: { data: createRedeemer(ref) },
      assets: { [sid]: 1n },
    }),
    streamOutputPart,
    output({
      address: p.recipientAddress,
      value: { lovelace: RECEIPT_MIN_LOVELACE, [h + sid]: 1n },
    }),
  ];
}
