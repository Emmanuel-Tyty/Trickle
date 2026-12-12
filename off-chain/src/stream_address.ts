/**
 * A stream's address: payment credential `Script(V)`, stake credential
 * `Inline(VerificationKey(sid))`. Mirrors `on-chain/lib/trickle/vesting.ak`'s
 * `stream_address` / `candidate_sid` — see spec/trickle.md §2.1.
 *
 * `V` is derived from the library's own pinned script (`vestingScript()`),
 * not hard-coded here a second time — resolving it this way means a bump of
 * `@contracts-library/meshjs` can never silently drift from what this file
 * assumes (spec/recon.md §3).
 */
import { deserializeAddress, resolveScriptHash } from "@meshsdk/core";
import { scriptAddressOf, vestingScript } from "@contracts-library/meshjs";

const script = vestingScript();

/** The library's vesting validator hash — a fixed constant, same on every network. */
export const vestingScriptHash = resolveScriptHash(script.code, script.version);

/** The address a stream with this `sid` lives at. */
export function streamAddress(sid: string, networkId: 0 | 1 = 0): string {
  return scriptAddressOf(vestingScriptHash, networkId, {
    hash: sid,
    isScript: false,
  });
}

/**
 * The reverse of `streamAddress`: if `address` is a vesting address with an
 * inline key-hash stake credential, its candidate `sid`. `null` for any
 * other shape — a bare vesting address, a script stake credential, or an
 * address at a different script entirely.
 */
export function candidateSid(address: string): string | null {
  const { scriptHash, stakeCredentialHash, stakeScriptCredentialHash } =
    deserializeAddress(address);
  if (scriptHash !== vestingScriptHash) return null;
  if (!stakeCredentialHash || stakeScriptCredentialHash) return null;
  return stakeCredentialHash;
}
