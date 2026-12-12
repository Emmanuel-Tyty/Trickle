import { describe, expect, it } from "vitest";

import { trickleScript, trickleScriptHash } from "./trickle_blueprint.js";
import { vestingScriptHash } from "./stream_address.js";

describe("trickleScript / trickleScriptHash", () => {
  it("resolves a well-formed compiled script", () => {
    const script = trickleScript();
    expect(script.version).toBe("V3");
    expect(script.code.length).toBeGreaterThan(0);
  });

  it("produces a 28-byte (56 hex char) hash", () => {
    expect(trickleScriptHash()).toMatch(/^[0-9a-f]{56}$/);
  });

  it("H is distinct from V — Trickle's own script, not the library's", () => {
    expect(trickleScriptHash()).not.toBe(vestingScriptHash);
  });

  it("is stable across calls (same compiled code every time)", () => {
    expect(trickleScriptHash()).toBe(trickleScriptHash());
  });
});
