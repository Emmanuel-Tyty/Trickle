import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authenticStreamUtxos, fetchCanonicalDatum } from "./read_streams.js";
import { streamAddress } from "./stream_address.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

const SID = "aa".repeat(28);
const KOIOS = "https://preprod.koios.rest/api/v1";
const ADDRESS = streamAddress(SID, 0);
const CANONICAL_CBOR = "d8799f...canonical...ff";
const LOOKALIKE_CBOR = "d8799f...different...ff";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchCanonicalDatum", () => {
  it("derives the canonical datum from the mint tx's own stream output (spec §4.4.1 steps 1-4)", async () => {
    const mock = fetch as unknown as ReturnType<typeof vi.fn>;
    mock
      .mockResolvedValueOnce(jsonResponse([{ minting_tx_hash: "mint-tx" }]))
      .mockResolvedValueOnce(
        jsonResponse([
          { outputs: [{ payment_addr: { bech32: ADDRESS }, datum_hash: "hash1" }] },
        ]),
      )
      .mockResolvedValueOnce(jsonResponse([{ bytes: CANONICAL_CBOR }]));

    const result = await fetchCanonicalDatum(KOIOS, SID, 0);
    expect(result).toEqual({ status: "ok", datumCbor: CANONICAL_CBOR, mintTxHash: "mint-tx" });
  });

  it("cannot-verify when no mint tx is found", async () => {
    const mock = fetch as unknown as ReturnType<typeof vi.fn>;
    mock.mockResolvedValueOnce(jsonResponse([{}]));
    const result = await fetchCanonicalDatum(KOIOS, SID, 0);
    expect(result.status).toBe("cannot-verify");
  });

  it("cannot-verify when the mint tx's outputs don't have exactly one match at the stream address", async () => {
    const mock = fetch as unknown as ReturnType<typeof vi.fn>;
    mock
      .mockResolvedValueOnce(jsonResponse([{ minting_tx_hash: "mint-tx" }]))
      .mockResolvedValueOnce(jsonResponse([{ outputs: [] }]));
    const result = await fetchCanonicalDatum(KOIOS, SID, 0);
    expect(result).toEqual({
      status: "cannot-verify",
      reason: "expected exactly one stream output in the mint tx, found 0",
    });
  });

  it("cannot-verify when the matching output has no inline datum", async () => {
    const mock = fetch as unknown as ReturnType<typeof vi.fn>;
    mock
      .mockResolvedValueOnce(jsonResponse([{ minting_tx_hash: "mint-tx" }]))
      .mockResolvedValueOnce(
        jsonResponse([{ outputs: [{ payment_addr: { bech32: ADDRESS }, datum_hash: null }] }]),
      );
    const result = await fetchCanonicalDatum(KOIOS, SID, 0);
    expect(result.status).toBe("cannot-verify");
  });

  it("cannot-verify on a network error — no fallback (spec §4.4.1)", async () => {
    const mock = fetch as unknown as ReturnType<typeof vi.fn>;
    mock.mockRejectedValueOnce(new Error("network down"));
    const result = await fetchCanonicalDatum(KOIOS, SID, 0);
    expect(result.status).toBe("cannot-verify");
  });
});

describe("authenticStreamUtxos", () => {
  function mockCanonicalChain() {
    const mock = fetch as unknown as ReturnType<typeof vi.fn>;
    mock
      .mockResolvedValueOnce(jsonResponse([{ minting_tx_hash: "mint-tx" }]))
      .mockResolvedValueOnce(
        jsonResponse([
          { outputs: [{ payment_addr: { bech32: ADDRESS }, datum_hash: "hash1" }] },
        ]),
      )
      .mockResolvedValueOnce(jsonResponse([{ bytes: CANONICAL_CBOR }]));
  }

  it("keeps only UTxOs whose datum byte-matches the canonical one, excluding a different-datum lookalike (test 10)", async () => {
    mockCanonicalChain();
    const fetcher = {
      fetchAddressUTxOs: vi.fn().mockResolvedValue([
        { input: { txHash: "a", outputIndex: 0 }, output: { address: ADDRESS, amount: [], plutusData: CANONICAL_CBOR } },
        { input: { txHash: "b", outputIndex: 0 }, output: { address: ADDRESS, amount: [], plutusData: LOOKALIKE_CBOR } },
      ]),
    };
    const result = await authenticStreamUtxos(fetcher, KOIOS, SID, 0);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.utxos).toHaveLength(1);
      expect(result.utxos[0]!.input.txHash).toBe("a");
    }
  });

  it("keeps an exact-copy lookalike too — it's authentic by the datum, not by who funded it (spec §4.4.1)", async () => {
    mockCanonicalChain();
    const fetcher = {
      fetchAddressUTxOs: vi.fn().mockResolvedValue([
        { input: { txHash: "a", outputIndex: 0 }, output: { address: ADDRESS, amount: [], plutusData: CANONICAL_CBOR } },
        { input: { txHash: "c", outputIndex: 0 }, output: { address: ADDRESS, amount: [], plutusData: CANONICAL_CBOR } },
      ]),
    };
    const result = await authenticStreamUtxos(fetcher, KOIOS, SID, 0);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.utxos).toHaveLength(2);
  });

  it("propagates cannot-verify without ever touching fetchAddressUTxOs", async () => {
    const mock = fetch as unknown as ReturnType<typeof vi.fn>;
    mock.mockResolvedValueOnce(jsonResponse([{}]));
    const fetcher = { fetchAddressUTxOs: vi.fn() };
    const result = await authenticStreamUtxos(fetcher, KOIOS, SID, 0);
    expect(result.status).toBe("cannot-verify");
    expect(fetcher.fetchAddressUTxOs).not.toHaveBeenCalled();
  });
});

// Sanity check unrelated to the mocks above: trickleScriptHash is used
// internally by fetchCanonicalDatum's asset_info call — confirm it's at
// least well-formed so a future refactor can't silently break that call.
it("trickleScriptHash used by the reader is well-formed", () => {
  expect(trickleScriptHash()).toMatch(/^[0-9a-f]{56}$/);
});
