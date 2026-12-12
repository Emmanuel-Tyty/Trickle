/**
 * Per-network deployment record — spec/trickle.md §4.5 step 4. Public data
 * only (hashes and addresses): safe to commit, never holds a key.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { vestingScriptHash } from "./stream_address.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

export type DeploymentRecord = {
  network: string;
  /** `H` — Trickle's own script hash: the receipt policy id and withdraw-0 credential. */
  trickleScriptHash: string;
  /** `V` — the library's fixed vesting-validator hash (spec/recon.md §3). Same on every network. */
  vestingScriptHash: string;
  /** The tx hash of `Script(H)`'s one-time stake-credential registration. */
  registrationTxHash: string;
  deployedAt: string;
};

function deploymentPath(network: string): string {
  return resolve("..", "deployments", `${network}.json`);
}

export function writeDeployment(record: DeploymentRecord): string {
  const path = deploymentPath(record.network);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  return path;
}

export function readDeployment(network: string): DeploymentRecord | undefined {
  const path = deploymentPath(network);
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf-8")) as DeploymentRecord;
}

/** Build the record for the current build's `H` and the library's fixed `V`. */
export function currentDeploymentRecord(
  network: string,
  registrationTxHash: string,
): DeploymentRecord {
  return {
    network,
    trickleScriptHash: trickleScriptHash(),
    vestingScriptHash,
    registrationTxHash,
    deployedAt: new Date().toISOString(),
  };
}
