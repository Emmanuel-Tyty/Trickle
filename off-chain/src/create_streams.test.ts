import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { createStreamsParts } from "./create_streams.js";
import { deriveSid } from "./sid.js";
import { streamAddress } from "./stream_address.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

const SENDER_PKH = "11".repeat(28);
const SEED = {
  input: { txHash: "aa".repeat(32), outputIndex: 0 },
  output: { address: serializeAddressObj(pubKeyAddress(SENDER_PKH), 0), amount: [] },
};

function recipient(byte: string): string {
  return serializeAddressObj(pubKeyAddress(byte.repeat(28)), 0);
}

describe("createStreamsParts — batch of 3 (spec test 2)", () => {
  const rows = [
    { recipientAddress: recipient("22"), vesting: [{ policyId: "", assetName: "", total: 10n }], startTime: 1000, endTime: 2000 },
    { recipientAddress: recipient("33"), vesting: [{ policyId: "", assetName: "", total: 20n }], startTime: 1000, endTime: 2000 },
    { recipientAddress: recipient("44"), vesting: [{ policyId: "", assetName: "", total: 30n }], startTime: 1000, endTime: 2000 },
  ];
  const parts = createStreamsParts({ seed: SEED, lockerPubKeyHash: SENDER_PKH, rows });

  it("spends the seed once, mints once, and has 3 stream outputs + 3 receipt outputs", () => {
    const kinds = parts.map((p) => (p as { kind: string }).kind);
    expect(kinds).toEqual(["spend", "mint", "output", "output", "output", "output", "output", "output"]);
  });

  it("mints exactly 3 distinct sids, each quantity 1", () => {
    const mintPart = parts.find((p) => (p as { kind: string }).kind === "mint") as {
      assets: Record<string, string>;
    };
    const sids = [0, 1, 2].map((i) => deriveSid(SEED.input, i));
    expect(mintPart.assets).toEqual({ [sids[0]!]: "1", [sids[1]!]: "1", [sids[2]!]: "1" });
  });

  it("each stream output is locked at its own streamAddress(sid)", () => {
    const streamOutputs = parts.slice(2, 5) as { output: { address: string } }[];
    for (let i = 0; i < 3; i++) {
      const sid = deriveSid(SEED.input, i);
      expect(streamOutputs[i]!.output.address).toBe(streamAddress(sid, 0));
    }
  });

  it("each recipient gets their own receipt", () => {
    const receiptOutputs = parts.slice(5, 8) as {
      output: { address: string; amount: { multiasset?: Record<string, Record<string, string>> } };
    }[];
    for (let i = 0; i < 3; i++) {
      const sid = deriveSid(SEED.input, i);
      expect(receiptOutputs[i]!.output.address).toBe(rows[i]!.recipientAddress);
      expect(receiptOutputs[i]!.output.amount.multiasset?.[trickleScriptHash()]).toEqual({ [sid]: "1" });
    }
  });
});

describe("createStreamsParts — multi-asset (spec test 3)", () => {
  it("locks ada plus a test token on one schedule", () => {
    const tokenPolicy = "55".repeat(28);
    const parts = createStreamsParts({
      seed: SEED,
      lockerPubKeyHash: SENDER_PKH,
      rows: [
        {
          recipientAddress: recipient("22"),
          vesting: [
            { policyId: "", assetName: "", total: 5_000_000n },
            { policyId: tokenPolicy, assetName: "74555344", total: 100n },
          ],
          startTime: 1000,
          endTime: 2000,
        },
      ],
    });
    const streamOutput = parts[2] as { output: { amount: { multiasset?: Record<string, unknown>; coin: string } } };
    expect(streamOutput.output.amount.coin).toBe("5000000");
    expect(streamOutput.output.amount.multiasset?.[tokenPolicy]).toEqual({ "74555344": "100" });
  });
});

describe("createStreamsParts — empty batch", () => {
  it("rejects zero rows", () => {
    expect(() => createStreamsParts({ seed: SEED, lockerPubKeyHash: SENDER_PKH, rows: [] })).toThrow();
  });
});
