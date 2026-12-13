/**
 * Frontend provider/network config, read from Vite's `import.meta.env`
 * (only `VITE_`-prefixed vars reach the browser bundle) — spec/trickle.md
 * §3, Phase 5. Blockfrost-only: a Demeter-hosted Blockfrost-compatible
 * *port* (hackathon-provisioned, no registration needed) by default, or
 * standard Blockfrost if you already have a project id. Koios was dropped
 * entirely — its real GET/POST responses never carried
 * Access-Control-Allow-Origin (only its OPTIONS preflight did, confirmed
 * directly), which meant every Koios-bound call needed the dev-server
 * proxy below and could never work in a production build; Blockfrost (and
 * the Demeter port) are properly CORS-enabled for a browser, confirmed
 * directly against real GET/POST responses.
 */
import { BlockfrostProvider } from "@meshsdk/core";

export type Network = "preview" | "preprod" | "mainnet";

export const NETWORK: Network = (import.meta.env.VITE_NETWORK as Network) || "preprod";
export const NETWORK_ID: 0 | 1 = NETWORK === "mainnet" ? 1 : 0;

// spec/trickle.md §7 documents this app as refusing mainnet — this is the
// actual enforcement of that, not just the wallet-vs-configured-network
// check in wallet.ts (which only catches a mismatch, not a deliberate
// mainnet config). This code is unaudited and hackathon-built; running it
// against mainnet funds is explicitly out of scope.
if (NETWORK === "mainnet") {
  throw new Error("Trickle refuses to run against mainnet — this build is unaudited and preprod/preview-only.");
}

export type AppProvider = BlockfrostProvider;

type ProviderConfig =
  | { kind: "demeter"; baseUrl: string; headers: Record<string, string> }
  | { kind: "official"; baseUrl: string; headers: Record<string, string>; projectId: string };

const OFFICIAL_HOST: Record<Network, string> = {
  preview: "cardano-preview",
  preprod: "cardano-preprod",
  mainnet: "cardano-mainnet",
};

/** Single source of truth for both `createAppProvider` and the raw-fetch reads in queries.ts — one env read, one set of error messages. */
function resolveProviderConfig(): ProviderConfig {
  const kind = (import.meta.env.VITE_PROVIDER as string | undefined) ?? "blockfrost-demeter";

  if (kind === "blockfrost") {
    const projectId = import.meta.env.VITE_BLOCKFROST_PROJECT_ID as string | undefined;
    if (!projectId) {
      throw new Error("VITE_PROVIDER=blockfrost needs VITE_BLOCKFROST_PROJECT_ID set.");
    }
    return {
      kind: "official",
      baseUrl: `https://${OFFICIAL_HOST[NETWORK]}.blockfrost.io/api/v0`,
      headers: { project_id: projectId },
      projectId,
    };
  }

  const url = import.meta.env.VITE_BLOCKFROST_DEMETER_URL as string | undefined;
  const key = import.meta.env.VITE_BLOCKFROST_DEMETER_KEY as string | undefined;
  if (!url || !key) {
    throw new Error(
      "VITE_PROVIDER=blockfrost-demeter (the default) needs VITE_BLOCKFROST_DEMETER_URL and VITE_BLOCKFROST_DEMETER_KEY set — claim a free port at https://demeter.run (Cardano Preprod > Blockfrost).",
    );
  }
  return { kind: "demeter", baseUrl: url.replace(/\/+$/, ""), headers: { "dmtr-api-key": key } };
}

/** The chain-reading/submitting provider the whole app uses. */
export function createAppProvider(): AppProvider {
  const cfg = resolveProviderConfig();
  if (cfg.kind === "official") return new BlockfrostProvider(cfg.projectId);

  // The single-arg `BlockfrostProvider(baseUrl)` overload (for a privately
  // hosted instance) attaches no auth header at all — Demeter's gateway
  // needs one (confirmed directly: `dmtr-api-key`). TS's field privacy is
  // compile-time only, so reaching into the instance to set it is the
  // lightest way to do this without forking the class.
  const provider = new BlockfrostProvider(cfg.baseUrl);
  (provider as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } } })
    ._axiosInstance.defaults.headers.common["dmtr-api-key"] = cfg.headers["dmtr-api-key"]!;
  return provider;
}

/**
 * The `{baseUrl, headers}` the canonical-datum reader (queries.ts) uses for
 * raw `fetch` calls Mesh's `BlockfrostProvider` has no method for (asset
 * mint-tx lookup, tx-level UTxOs, asset transaction history) — same
 * provider choice as `createAppProvider`, just exposed as plain values
 * instead of reaching into a Mesh instance's private axios config twice.
 */
export function blockfrostRest(): { baseUrl: string; headers: Record<string, string> } {
  const cfg = resolveProviderConfig();
  return { baseUrl: cfg.baseUrl, headers: cfg.headers };
}

const EXPLORER_HOST: Record<Network, string> = {
  preview: "preview.cardanoscan.io",
  preprod: "preprod.cardanoscan.io",
  mainnet: "cardanoscan.io",
};

/** A block-explorer link for a tx hash, on whichever network `VITE_NETWORK` is currently set to. */
export function explorerTxUrl(txHash: string): string {
  return `https://${EXPLORER_HOST[NETWORK]}/transaction/${txHash}`;
}

/**
 * The interface fee rate — a percentage of a stream's locked ada, not a
 * flat per-stream amount (BUSINESS.md §5: "a small percentage of value
 * locked", matching Streamflow's own model). Defaults to 0.5%;
 * `VITE_FEE_BPS` overrides it in basis points (50 = 0.5%).
 */
export function feeBps(): number {
  const raw = (import.meta.env.VITE_FEE_BPS as string | undefined)?.trim();
  const parsed = raw ? Number(raw) : NaN;
  // Integer only (BigInt(feeBps()) below throws on a fraction) and capped
  // at 10_000 (100%) — a misconfigured value degrades to the 50bps default
  // rather than corrupting every create transaction's fee.
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 10_000 ? parsed : 50;
}

/**
 * Fee lovelace for a given locked-ada amount, at the current `feeBps()`
 * rate — zeroed out below Cardano's ~1 ADA min-UTxO floor instead of
 * producing a sub-floor output that would make the *whole* create
 * transaction fail on submit (`OutputTooSmallUTxO`). Confirmed directly:
 * at the 0.5% default, any batch locking under ~200 ADA produces exactly
 * that — including this app's own demo streams (5/3 ADA).
 */
const MIN_UTXO_LOVELACE = 1_000_000n;
export function feeLovelaceFor(lockedLovelace: bigint): bigint {
  const fee = (lockedLovelace * BigInt(feeBps())) / 10_000n;
  return fee >= MIN_UTXO_LOVELACE ? fee : 0n;
}

/**
 * The interface fee's destination, or `undefined` if unset — the fee is
 * entirely optional and off by default, since it's an off-chain-only
 * convention charged by this frontend, not something `trickle-off-chain`
 * or the validator enforces (see spec/trickle.md §8). Degrades gracefully:
 * no address configured means no fee output, not a thrown error.
 */
export function feeTreasuryAddress(): string | undefined {
  const addr = (import.meta.env.VITE_FEE_TREASURY_ADDRESS as string | undefined)?.trim();
  return addr ? addr : undefined;
}
