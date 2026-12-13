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
