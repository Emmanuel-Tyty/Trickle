import { scriptAddressOf } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { candidateSid, streamAddress, vestingScriptHash } from "./stream_address.js";

const SID = "ab".repeat(28);
const OTHER_SCRIPT_HASH = "00".repeat(28);

describe("vestingScriptHash", () => {
  it("matches the fixed constant pinned on-chain (spec/recon.md §3)", () => {
    expect(vestingScriptHash).toBe(
      "22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1",
    );
  });
});

describe("streamAddress / candidateSid", () => {
  it("round-trips a sid through its address", () => {
    expect(candidateSid(streamAddress(SID))).toBe(SID);
  });

  it("is null for an address at a different script", () => {
    const notOurs = scriptAddressOf(OTHER_SCRIPT_HASH, 0, {
      hash: SID,
      isScript: false,
    });
    expect(candidateSid(notOurs)).toBeNull();
  });

  it("is null for a bare vesting address with no stake credential", () => {
    const bare = scriptAddressOf(vestingScriptHash, 0);
    expect(candidateSid(bare)).toBeNull();
  });

  it("is null for a vesting address with a script stake credential", () => {
    const scriptStake = scriptAddressOf(vestingScriptHash, 0, {
      hash: SID,
      isScript: true,
    });
    expect(candidateSid(scriptStake)).toBeNull();
  });
});
