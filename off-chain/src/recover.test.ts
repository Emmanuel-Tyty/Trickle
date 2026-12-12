import { vestingScriptAddress } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { recoverStreamParts } from "./recover.js";

const DATUM = {
  beneficiary: { kind: "script" as const, hash: "aa".repeat(28) },
  locker: { kind: "key" as const, hash: "bb".repeat(28) },
  vesting: [{ policyId: "", assetName: "", total: 100n }],
  startTime: 1000,
  endTime: 2000,
  recoveryTime: 3000,
};

const VESTING_UTXO = {
  input: { txHash: "cc".repeat(32), outputIndex: 0 },
  output: { address: vestingScriptAddress(0), amount: [{ unit: "lovelace", quantity: "1500000" }] },
};

describe("recoverStreamParts", () => {
  it("builds parts when validFrom is after recoveryTime", () => {
    const parts = recoverStreamParts({ vestingUtxo: VESTING_UTXO, datum: DATUM, validFrom: 3001 });
    expect(parts.length).toBeGreaterThan(0);
  });

  it("rejects validFrom before recoveryTime (library's own check)", () => {
    expect(() =>
      recoverStreamParts({ vestingUtxo: VESTING_UTXO, datum: DATUM, validFrom: 2500 }),
    ).toThrow();
  });
});
