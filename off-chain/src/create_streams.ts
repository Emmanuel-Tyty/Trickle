/**
 * Create N Trickle streams in one transaction — spec/trickle.md §3.1 (the
 * CSV/bulk-create flow). One seed, `n` receipts minted under `H` with
 * `Create{seed}`, `n` stream outputs (library `lockParts`, address patched
 * to each row's own `sid` — see create_stream.ts for why), `n` receipt
 * sends. The single-row `createStreamParts` is this with one row.
 */
import { type Data, mConStr0, mOutputReference, mint, output, spend, type PartEntry, type TxInput, type UTxO } from "@meshsdk/core";
import { lockParts, type VestedAsset } from "@contracts-library/meshjs";

import { streamDatum } from "./datum.js";
import { deriveSid } from "./sid.js";
import { streamAddress } from "./stream_address.js";
import { trickleScript, trickleScriptHash } from "./trickle_blueprint.js";

/** Min-ada floor for the plain output sending each receipt token (spec §3.1). */
export const RECEIPT_MIN_LOVELACE = 1_500_000n;

/** Same seed-shape tolerance as create_stream.ts (nested `UTxO` or flat `Utxo`). */
export type StreamSeedUtxo = UTxO | (TxInput & Record<string, unknown>);

function isNestedUtxo(seed: StreamSeedUtxo): seed is UTxO {
  return "input" in seed;
}

export function seedRef(seed: StreamSeedUtxo): TxInput {
  return isNestedUtxo(seed) ? seed.input : seed;
}

export type StreamRow = {
  /** Who receives this row's receipt token. */
  recipientAddress: string;
  /** The locked bundle and its totals — any number of assets (spec test 3). */
  vesting: VestedAsset[];
  startTime: number;
  endTime: number;
  /** Defaults to `endTime + 90 days` (spec §3.1). */
  recoveryTime?: number;
};

export type CreateStreamsParams = {
  /** The one-shot UTxO every row's `sid` is derived from; must be an input of the tx. */
  seed: StreamSeedUtxo;
  /** The sender — the only party who can recover any of these streams. */
  lockerPubKeyHash: string;
  rows: StreamRow[];
  networkId?: 0 | 1;
};

/**
 * `Create { seed }` — constructor index 0 (first-declared variant) of
 * `trickle.ak`'s `MintAction`. The same redeemer regardless of batch size:
 * `n` is read on-chain from how many tokens are actually minted, not from
 * the redeemer.
 */
function createRedeemer(seed: TxInput): Data {
  return mConStr0([mOutputReference(seed.txHash, seed.outputIndex)]);
}

/** One row's stream output, address patched to its own `sid` (see create_stream.ts). */
function streamOutputPart(
  sid: string,
  row: StreamRow,
  lockerPubKeyHash: string,
  networkId: 0 | 1,
): PartEntry {
  const datum = streamDatum({
    lockerPubKeyHash,
    vesting: row.vesting,
    startTime: row.startTime,
    endTime: row.endTime,
    recoveryTime: row.recoveryTime,
  });
  const [lockPart] = lockParts({ datum, networkId }) as {
    kind: "output";
    output: { address: string; amount: unknown; datum?: unknown };
  }[];
  return {
    ...lockPart,
    output: { ...lockPart.output, address: streamAddress(sid, networkId) },
  } as unknown as PartEntry;
}

export function createStreamsParts(p: CreateStreamsParams): PartEntry[] {
  if (p.rows.length === 0) throw new Error("createStreamsParts: at least one row is required");

  const ref = seedRef(p.seed);
  const networkId = p.networkId ?? 0;
  const h = trickleScriptHash();
  const sids = p.rows.map((_, i) => deriveSid(ref, i));

  const mintAssets: Record<string, bigint> = {};
  for (const sid of sids) mintAssets[sid] = 1n;

  const streamParts = p.rows.map((row, i) =>
    streamOutputPart(sids[i]!, row, p.lockerPubKeyHash, networkId),
  );
  const receiptParts = p.rows.map((row, i) =>
    output({
      address: row.recipientAddress,
      value: { lovelace: RECEIPT_MIN_LOVELACE, [h + sids[i]!]: 1n },
    }),
  );

  return [
    spend.pubKey({ utxo: p.seed }),
    mint.plutus({
      script: trickleScript(),
      redeemer: { data: createRedeemer(ref) },
      assets: mintAssets,
    }),
    ...streamParts,
    ...receiptParts,
  ];
}
