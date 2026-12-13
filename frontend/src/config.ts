/**
 * Frontend provider/network config, read from Vite's `import.meta.env`
 * (only `VITE_`-prefixed vars reach the browser bundle) — spec/trickle.md
 * §3, Phase 5. Originally Koios-by-default since Blockfrost stopped
 * accepting new registrations in Dec 2026 — but a Demeter-hosted
 * Blockfrost-compatible *port* (hackathon-provisioned, no registration
 * needed) turned out to be both more reliable and properly CORS-enabled
 * for a browser (confirmed directly: Koios's actual responses never carry
 * Access-Control-Allow-Origin, only its OPTIONS preflight does; this port's
 * real GET/POST responses do). That's now the default for building and
 * submitting transactions. Koios stays wired in separately (`koiosBaseUrl`,
 * below) purely for the canonical-datum authenticity reader (spec §4.4.1),
 * which is Koios-specific REST calls unrelated to which main provider is
 * chosen — decoupled on purpose, so switching the main provider never
 * breaks that reader.
 */
import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";

export type Network = "preview" | "preprod" | "mainnet";

export const NETWORK: Network = (import.meta.env.VITE_NETWORK as Network) || "preprod";
export const NETWORK_ID: 0 | 1 = NETWORK === "mainnet" ? 1 : 0;

// Koios's actual GET/POST responses never carry Access-Control-Allow-Origin
// (only its OPTIONS preflight does — confirmed directly with curl against
// preprod.koios.rest), so a real browser blocks every call with a bare
// "Network Error" despite the request working fine from Node or curl.
// `/koios-api` is vite.config.ts's dev-server proxy, which sidesteps CORS
// entirely since the browser only ever talks to its own origin. Dev-only —
// doesn't help a production build, but `just frontend` runs `vite dev`.
const KOIOS_PROXY_PATH = "/koios-api";

export type AppProvider = BlockfrostProvider | KoiosProvider;

/** The chain-reading/submitting provider the whole app uses. */
export function createAppProvider(): AppProvider {
  const kind = (import.meta.env.VITE_PROVIDER as string | undefined) ?? "blockfrost";

  if (kind === "blockfrost-demeter") {
    const url = import.meta.env.VITE_BLOCKFROST_DEMETER_URL as string | undefined;
    const key = import.meta.env.VITE_BLOCKFROST_DEMETER_KEY as string | undefined;
    if (!url || !key) {
      throw new Error("VITE_PROVIDER=blockfrost-demeter needs VITE_BLOCKFROST_DEMETER_URL and VITE_BLOCKFROST_DEMETER_KEY set.");
    }
    // The single-arg `BlockfrostProvider(baseUrl)` overload (for a privately
    // hosted instance) attaches no auth header at all — Demeter's gateway
    // needs one (confirmed directly: `dmtr-api-key`, and it also happens to
    // accept Mesh's own `project_id` header name, but `dmtr-api-key` is the
    // documented convention). TS's field privacy is compile-time only, so
    // reaching into the instance to set it is the lightest way to do this
    // without forking the class.
    const provider = new BlockfrostProvider(url);
    (provider as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } } })
      ._axiosInstance.defaults.headers.common["dmtr-api-key"] = key;
    return provider;
  }

  if (kind === "blockfrost") {
    const projectId = import.meta.env.VITE_BLOCKFROST_PROJECT_ID as string | undefined;
    if (!projectId) {
      throw new Error("VITE_PROVIDER=blockfrost needs VITE_BLOCKFROST_PROJECT_ID set.");
    }
    return new BlockfrostProvider(projectId);
  }

  // The single-arg `KoiosProvider(baseUrl)` overload (used so the proxy path
  // below can be a same-origin URL) carries no slot for an API key — the
  // dev proxy is same-origin and unauthenticated by design, so a configured
  // key wouldn't currently reach Koios through it anyway.
  const base = new URL(KOIOS_PROXY_PATH, window.location.origin).toString();
  return new KoiosProvider(base);
}

/**
 * The base URL the canonical-datum reader's raw Koios calls go to (spec
 * §4.4.1) — always available regardless of which provider `createAppProvider`
 * returns, since that reader's logic is Koios-specific REST calls, decoupled
 * on purpose from the main provider choice (see the top-of-file note).
 */
export function koiosBaseUrl(): string {
  return KOIOS_PROXY_PATH;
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
