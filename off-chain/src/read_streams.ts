/**
 * Reading Trickle stream state — spec/trickle.md §4.4.1 (the lookalike /
 * authenticity rule) and §4.7 (no indexer). The one thing worth repeating
 * from the spec: the canonical datum comes **only** from the receipt's own
 * mint transaction, never from metadata, and there is no fallback — a
 * provider that can't return the mint tx's outputs means "cannot verify",
 * full stop.
 *
 * Koios's full `tx_info` output (payment address + datum hash per output)
 * and `datum_info` (the actual datum bytes for a hash) aren't wrapped by
 * Mesh's `KoiosProvider` at all — confirmed directly against a real
 * deployed stream on preprod while building this. The spec explicitly
 * allows raw Koios REST calls where Mesh lacks a method (§4.7), so this
 * talks to Koios directly for those two calls; everything else goes
 * through the ordinary `IFetcher` (`fetchAssetMetadata`,
 * `fetchCollectionAssets`, `fetchAssetAddresses`, `fetchAddressUTxOs`).
 */
import type { IFetcher, UTxO } from "@meshsdk/core";

import { streamAddress } from "./stream_address.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

export type CanonicalDatumResult =
  | { status: "ok"; datumCbor: string; mintTxHash: string }
  | { status: "cannot-verify"; reason: string };

type KoiosTxInfoOutput = {
  payment_addr?: { bech32?: string };
  datum_hash?: string | null;
};

async function koiosPost(baseUrl: string, path: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Koios ${path} returned HTTP ${res.status}`);
  return res.json();
}

/**
 * Derive the canonical datum for `sid`'s receipt: find its first (only,
 * since Burn is cut from scope — spec/recon.md §6.2) mint transaction, the
 * exactly-one stream output in it (M3 guarantees this on the mint side),
 * and that output's inline datum.
 *
 * `koiosBaseUrl` — e.g. `https://preprod.koios.rest/api/v1` — a Koios
 * instance is required; this has no Blockfrost equivalent yet (spec §4.7
 * marks that as unverified).
 */
export async function fetchCanonicalDatum(
  koiosBaseUrl: string,
  sid: string,
  networkId: 0 | 1,
): Promise<CanonicalDatumResult> {
  const h = trickleScriptHash();

  let assetInfo: { minting_tx_hash?: string }[];
  try {
    assetInfo = (await koiosPost(koiosBaseUrl, "/asset_info", {
      _asset_list: [[h, sid]],
    })) as typeof assetInfo;
  } catch {
    return { status: "cannot-verify", reason: "could not reach Koios for asset_info" };
  }
  const mintTxHash = assetInfo[0]?.minting_tx_hash;
  if (!mintTxHash) return { status: "cannot-verify", reason: "no mint transaction found for this receipt" };

  let txInfo: { outputs?: KoiosTxInfoOutput[] }[];
  try {
    txInfo = (await koiosPost(koiosBaseUrl, "/tx_info", {
      _tx_hashes: [mintTxHash],
    })) as typeof txInfo;
  } catch {
    return { status: "cannot-verify", reason: "could not fetch the mint transaction" };
  }
  const outputs = txInfo[0]?.outputs ?? [];
  const address = streamAddress(sid, networkId);
  const matches = outputs.filter((o) => o.payment_addr?.bech32 === address);
  if (matches.length !== 1) {
    return {
      status: "cannot-verify",
      reason: `expected exactly one stream output in the mint tx, found ${matches.length}`,
    };
  }
  const datumHash = matches[0]!.datum_hash;
  if (!datumHash) return { status: "cannot-verify", reason: "the stream output has no inline datum" };

  let datumInfo: { bytes?: string }[];
  try {
    datumInfo = (await koiosPost(koiosBaseUrl, "/datum_info", {
      _datum_hashes: [datumHash],
    })) as typeof datumInfo;
  } catch {
    return { status: "cannot-verify", reason: "could not fetch the canonical datum's bytes" };
  }
  const datumCbor = datumInfo[0]?.bytes;
  if (!datumCbor) return { status: "cannot-verify", reason: "Koios returned no bytes for the datum hash" };

  return { status: "ok", datumCbor, mintTxHash };
}

export type AuthenticStreamResult =
  | { status: "ok"; utxos: UTxO[]; canonicalDatumCbor: string }
  | { status: "cannot-verify"; reason: string };

/**
 * The authentic state of a stream: UTxOs at its address whose datum is
 * byte-identical to the canonical datum (spec §4.4.1). Anything else —
 * different-datum or script-stake lookalikes — is silently excluded, never
 * surfaced as an error; only a failure to establish the canonical datum
 * itself is "cannot-verify".
 */
export async function authenticStreamUtxos(
  fetcher: Pick<IFetcher, "fetchAddressUTxOs">,
  koiosBaseUrl: string,
  sid: string,
  networkId: 0 | 1,
): Promise<AuthenticStreamResult> {
  const canonical = await fetchCanonicalDatum(koiosBaseUrl, sid, networkId);
  if (canonical.status !== "ok") return canonical;

  const utxos = await fetcher.fetchAddressUTxOs(streamAddress(sid, networkId));
  const authentic = utxos.filter((u) => u.output.plutusData === canonical.datumCbor);
  return { status: "ok", utxos: authentic, canonicalDatumCbor: canonical.datumCbor };
}
