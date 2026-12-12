import { describe, expect, it } from "vitest";

import { registerTrickle } from "./deploy.js";

describe("registerTrickle", () => {
  it("builds a certificate part", () => {
    const part = registerTrickle();
    expect(part).toBeDefined();
    expect(typeof part).toBe("object");
  });

  it("is stable across calls", () => {
    expect(registerTrickle()).toEqual(registerTrickle());
  });
});
