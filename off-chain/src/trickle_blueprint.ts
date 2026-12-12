/**
 * The compiled `trickle` script and its hash `H` — the policy id of every
 * Trickle receipt, and the beneficiary credential written into every
 * Trickle stream's datum. Unlike `V` (stream_address.ts, fixed and external
 * to this build), `H` comes from **this project's own** blueprint: it
 * changes whenever `on-chain/validators/trickle.ak` changes, so it is read
 * at build time, never hard-coded.
 *
 * `mint`, `withdraw` and `else` all compile to byte-identical code (verified
 * directly against the real blueprint — one script, several entry points),
 * so any of their titles resolves to the same script.
 */
import { applyCborEncoding, type PlutusScript, resolveScriptHash } from "@meshsdk/core";

import { bundledBlueprint, findValidator, hasBundledBlueprint } from "./contract.js";

/** The compiled Trickle script, in the double-CBOR-encoded form Mesh expects. */
export function trickleScript(): PlutusScript {
  if (!hasBundledBlueprint() || bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  const code = findValidator(bundledBlueprint, "trickle.mint");
  return { code: applyCborEncoding(code), version: "V3" };
}

/** `H`: the Trickle script's hash — policy id and beneficiary credential alike. */
export function trickleScriptHash(): string {
  const script = trickleScript();
  return resolveScriptHash(script.code, script.version);
}
