import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { createStreamParts } from "./create_stream.js";
import { deriveSid } from "./sid.js";
import { streamAddress } from "./stream_address.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

const SENDER_PKH = "11".repeat(28);
const RECIPIENT_PKH = "22".repeat(28);

const SENDER_ADDRESS = serializeAddressObj(pubKeyAddress(SENDER_PKH), 0);
const RECIPIENT = serializeAddressObj(pubKeyAddress(RECIPIENT_PKH), 0);

const SEED = {
  input: { txHash: "aa".repeat(32), outputIndex: 0 },
  output: { address: SENDER_ADDRESS, amount: [{ unit: "lovelace", quantity: "10000000" }] },
};

describe("createStreamParts", () => {
  const parts = createStreamParts({
    seed: SEED,
    recipientAddress: RECIPIENT,
    lockerPubKeyHash: "11".repeat(28),
    vesting: [{ policyId: "", assetName: "", total: 100n }],
    startTime: 1000,
    endTime: 2000,
  });

  it("spends the seed, mints the receipt, locks the stream, and sends the receipt", () => {
    const kinds = parts.map((p) => (p as { kind: string }).kind);
    expect(kinds).toEqual(["spend", "mint", "output", "output"]);
  });

  it("mints exactly one unit of the derived sid under H", () => {
    const sid = deriveSid(SEED.input, 0);
    const mintPart = parts.find((p) => (p as { kind: string }).kind === "mint") as {
      policyId: string;
      assets: Record<string, string>;
    };
    expect(mintPart.policyId).toBe(trickleScriptHash());
    expect(mintPart.assets).toEqual({ [sid]: "1" });
  });

  it("sends the receipt unit (H + sid) to the recipient", () => {
    const sid = deriveSid(SEED.input, 0);
    const receiptPart = parts[parts.length - 1] as {
      output: { address: string; amount: { multiasset?: Record<string, Record<string, string>> } };
    };
    expect(receiptPart.output.address).toBe(RECIPIENT);
    expect(receiptPart.output.amount.multiasset?.[trickleScriptHash()]).toEqual({ [sid]: "1" });
  });

  // This is the check that would have caught the real bug: `lockParts`
  // alone builds its output at the library's bare `vestingScriptAddress`
  // (payment-only, no stake credential) — only live-devnet mint evaluation
  // surfaced that `stake_credential` was `None` where it had to be
  // `Some(Inline(VerificationKey(sid)))`, because nothing here was
  // asserting the actual address before this test existed.
  it("locks the stream at streamAddress(sid), not the library's bare vestingScriptAddress", () => {
    const sid = deriveSid(SEED.input, 0);
    const lockPart = parts[2] as { kind: string; output: { address: string } };
    expect(lockPart.kind).toBe("output");
    expect(lockPart.output.address).toBe(streamAddress(sid, 0));
  });
});

// `TxBuilder.readPayer` hands back this flat shape, not the nested `UTxO`
// above — caught on a real devnet when `deriveSid` crashed reading
// `seed.input` off an object that only ever had `.txHash`/`.outputIndex`
// directly. This guards the fix: both shapes must derive the identical sid.
describe("createStreamParts (flat Utxo shape, as TxBuilder.readPayer returns)", () => {
  const FLAT_SEED = {
    txHash: "aa".repeat(32),
    outputIndex: 0,
    address: SENDER_ADDRESS,
    value: { lovelace: 10_000_000n },
  };

  it("derives the same sid as the nested-UTxO shape for the same ref", () => {
    const parts = createStreamParts({
      seed: FLAT_SEED,
      recipientAddress: RECIPIENT,
      lockerPubKeyHash: "11".repeat(28),
      vesting: [{ policyId: "", assetName: "", total: 100n }],
      startTime: 1000,
      endTime: 2000,
    });
    const sid = deriveSid(SEED.input, 0);
    const mintPart = parts.find((p) => (p as { kind: string }).kind === "mint") as {
      assets: Record<string, string>;
    };
    expect(mintPart.assets).toEqual({ [sid]: "1" });
  });
});
