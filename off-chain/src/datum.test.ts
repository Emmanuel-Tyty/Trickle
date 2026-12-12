import { describe, expect, it } from "vitest";

import { DEFAULT_RECOVERY_WINDOW_MS, streamDatum } from "./datum.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

const LOCKER_PKH = "11".repeat(28);

describe("streamDatum", () => {
  it("always sets beneficiary to Script(H)", () => {
    const datum = streamDatum({
      lockerPubKeyHash: LOCKER_PKH,
      vesting: [{ policyId: "", assetName: "", total: 100n }],
      startTime: 1000,
      endTime: 2000,
    });
    expect(datum.beneficiary).toEqual({ kind: "script", hash: trickleScriptHash() });
  });

  it("sets locker to a key credential from the given pub key hash", () => {
    const datum = streamDatum({
      lockerPubKeyHash: LOCKER_PKH,
      vesting: [{ policyId: "", assetName: "", total: 100n }],
      startTime: 1000,
      endTime: 2000,
    });
    expect(datum.locker).toEqual({ kind: "key", hash: LOCKER_PKH });
  });

  it("defaults recoveryTime to endTime + 90 days", () => {
    const datum = streamDatum({
      lockerPubKeyHash: LOCKER_PKH,
      vesting: [{ policyId: "", assetName: "", total: 100n }],
      startTime: 1000,
      endTime: 2000,
    });
    expect(datum.recoveryTime).toBe(2000 + DEFAULT_RECOVERY_WINDOW_MS);
  });

  it("accepts an explicit recoveryTime", () => {
    const datum = streamDatum({
      lockerPubKeyHash: LOCKER_PKH,
      vesting: [{ policyId: "", assetName: "", total: 100n }],
      startTime: 1000,
      endTime: 2000,
      recoveryTime: 5000,
    });
    expect(datum.recoveryTime).toBe(5000);
  });

  it("sorts an unsorted vesting bundle", () => {
    const tokenPolicy = "aa".repeat(28);
    const datum = streamDatum({
      lockerPubKeyHash: LOCKER_PKH,
      vesting: [
        { policyId: tokenPolicy, assetName: "62", total: 1n },
        { policyId: tokenPolicy, assetName: "61", total: 1n },
      ],
      startTime: 1000,
      endTime: 2000,
    });
    expect(datum.vesting.map((a) => a.assetName)).toEqual(["61", "62"]);
  });

  it("rejects startTime >= endTime", () => {
    expect(() =>
      streamDatum({
        lockerPubKeyHash: LOCKER_PKH,
        vesting: [{ policyId: "", assetName: "", total: 100n }],
        startTime: 2000,
        endTime: 2000,
      }),
    ).toThrow();
  });

  it("rejects an explicit recoveryTime that isn't after endTime", () => {
    expect(() =>
      streamDatum({
        lockerPubKeyHash: LOCKER_PKH,
        vesting: [{ policyId: "", assetName: "", total: 100n }],
        startTime: 1000,
        endTime: 2000,
        recoveryTime: 2000,
      }),
    ).toThrow();
  });
});
