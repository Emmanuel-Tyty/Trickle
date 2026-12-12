/**
 * One-time, per-network setup for `Script(H)`'s withdraw-0 mechanic — spec
 * §2.4/§4.5. `H`'s stake credential must be registered before any claim's
 * zero-ada withdrawal from it is accepted (L1, confirmed working end to end
 * on a Yaci devnet in Phase 0 recon).
 *
 * Reuses the library's own `registerWithdrawalScript` verbatim: it already
 * builds the exact Conway `reg_cert` + script-witness shape `H` needs, and
 * nothing about it is vesting-specific — only the script differs.
 */
import type { CertificatePart, IFetcher } from "@meshsdk/core";
import { registerWithdrawalScript, rewardAddressOf } from "@contracts-library/meshjs";

import { trickleScript, trickleScriptHash } from "./trickle_blueprint.js";

/**
 * The certificate part that registers `Script(H)`'s stake credential.
 * Build it with a Mesh `TxBuilder` (`txBuilder.build([registerTrickle()], { payer })`)
 * and submit once per network — the deposit is never refunded on purpose
 * (`contracts_library/withdraw_zero.ak`'s `accept_registration` refuses
 * every certificate but registration, so the credential can never be
 * deregistered and break every future claim).
 */
export function registerTrickle(): CertificatePart {
  return registerWithdrawalScript(trickleScript());
}

/**
 * Whether `Script(H)`'s stake credential is already registered on this
 * network. Registration is permanent (`accept_registration` refuses every
 * other certificate, §2 above), so a second registration attempt is
 * rejected by the ledger outright — check first rather than treating that
 * rejection as success or failure.
 *
 * > [!WARNING]
 * > **Not reliable against Yaci Store** (devnet's indexer): its `/accounts`
 * > endpoint returns a zeroed 200 (`controlled_amount: 0, pool_id: null`)
 * > for *any* well-formed reward address, registered or not, rather than a
 * > 404 for one that was never registered — confirmed directly against a
 * > real devnet while chasing a `ConwayWithdrawalsMissingAccounts` ledger
 * > rejection this check had silently let through as a false "already
 * > registered". Untested against Koios/Blockfrost, which may behave
 * > better; until confirmed, prefer `deployments/<network>.json` (spec
 * > §4.5 step 4) as the source of truth for whether `just deploy` already
 * > ran on a given network, rather than asking the chain.
 */
export async function isTrickleRegistered(
  fetcher: Pick<IFetcher, "fetchAccountInfo">,
  networkId: 0 | 1 = 0,
): Promise<boolean> {
  try {
    const info = await fetcher.fetchAccountInfo(rewardAddressOf(trickleScriptHash(), networkId));
    return info !== undefined;
  } catch {
    // Not found (never registered) surfaces as a fetch error on most providers.
    return false;
  }
}
