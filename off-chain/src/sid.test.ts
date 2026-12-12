import { describe, expect, it } from "vitest";

import { deriveSid } from "./sid.js";

// Shared cross-language vector with on-chain/lib/trickle/sid.test.ak's
// `cross_language_vector_matches` — both sides are checked against this
// exact hash, independently, so a drift on either side is caught by
// `just test` rather than discovered on a live tx (spec §5.3).
const SEED = {
  txHash: "aa".repeat(32),
  outputIndex: 0,
};
const KNOWN_SID =
  "a2520282b58f44195d74f99a379c8df045431c72c6028fa392c1f242";

describe("deriveSid", () => {
  it("matches the on-chain test vector byte for byte", () => {
    expect(deriveSid(SEED, 0)).toBe(KNOWN_SID);
  });

  it("produces a 28-byte (56 hex char) hash", () => {
    expect(deriveSid(SEED, 1)).toMatch(/^[0-9a-f]{56}$/);
  });

  it("distinct seeds or indices give distinct sids", () => {
    const a = deriveSid(SEED, 0);
    const b = deriveSid(SEED, 1);
    const c = deriveSid({ ...SEED, outputIndex: 1 }, 0);
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("accepts the boundary value 65535 for both outputIndex and i", () => {
    expect(() => deriveSid({ ...SEED, outputIndex: 65535 }, 65535)).not.toThrow();
  });

  it("rejects an outputIndex above 65535 — no truncation", () => {
    expect(() => deriveSid({ ...SEED, outputIndex: 65536 }, 0)).toThrow();
  });

  it("rejects an i above 65535 — no truncation", () => {
    expect(() => deriveSid(SEED, 65536)).toThrow();
  });

  it("rejects a negative i", () => {
    expect(() => deriveSid(SEED, -1)).toThrow();
  });
});
