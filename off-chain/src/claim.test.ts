import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { vestingScriptAddress } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { claimStreamParts } from "./claim.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

const HOLDER_PKH = "33".repeat(28);
const HOLDER_ADDRESS = serializeAddressObj(pubKeyAddress(HOLDER_PKH), 0);

const DATUM = {
  beneficiary: { kind: "script" as const, hash: trickleScriptHash() },
  locker: { kind: "key" as const, hash: "cc".repeat(28) },
  vesting: [{ policyId: "", assetName: "", total: 100n }],
  startTime: 1000,
  endTime: 2000,
  recoveryTime: 3000,
};

const VESTING_UTXO = {
  input: { txHash: "dd".repeat(32), outputIndex: 0 },
  output: { address: vestingScriptAddress(0), amount: [{ unit: "lovelace", quantity: "1500000" }] },
};

const SID = "ee".repeat(28);
const RECEIPT_UTXO = {
  input: { txHash: "ff".repeat(32), outputIndex: 0 },
  output: {
    address: HOLDER_ADDRESS,
    amount: [{ unit: trickleScriptHash() + SID, quantity: "1" }],
  },
};

describe("claimStreamParts", () => {
  const parts = claimStreamParts({
    vestingUtxo: VESTING_UTXO,
    datum: DATUM,
    receiptUtxo: RECEIPT_UTXO,
    validFrom: 1500,
  });

  it("spends the receipt UTxO (proves ownership, W2)", () => {
    const receiptSpend = parts[0] as { kind: string; link?: { txHash: string; outputIndex: number } };
    expect(receiptSpend.kind).toBe("spend");
  });

  it("spends the vesting UTxO via the library's claimParts", () => {
    const kinds = parts.flat().map((p) => (p as { kind?: string })?.kind);
    expect(kinds.filter((k) => k === "spend")).toHaveLength(2);
  });

  it("invokes trickle.withdraw with the Claim redeemer via a zero-ada withdrawal", () => {
    const withdrawal = parts
      .flat()
      .find((p) => (p as { kind?: string })?.kind === "withdrawal") as {
      amount: string;
      witness: { script: { scriptHash: string }; redeemer: { data: { hex: string } } };
    };
    expect(withdrawal.amount).toBe("0");
    expect(withdrawal.witness.script.scriptHash).toBe(trickleScriptHash());
    expect(withdrawal.witness.redeemer.data.hex).toBe("d87980");
  });

  it("sets the validity lower bound to validFrom", () => {
    const validity = parts.flat().find((p) => (p as { kind?: string })?.kind === "validity") as {
      from?: number;
    };
    expect(validity.from).toBe(1500);
  });
});
