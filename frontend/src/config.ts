/**
 * Frontend provider/network config, read from Vite's `import.meta.env`
 * (only `VITE_`-prefixed vars reach the browser bundle) — spec/trickle.md
 * §3, Phase 5. Koios is the default and needs no key, since Blockfrost
 * stopped accepting new registrations in Dec 2026 (most judges won't have
 * a key); Blockfrost stays supported for anyone who already has one.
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
  const kind = (import.meta.env.VITE_PROVIDER as string | undefined) ?? "koios";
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

/** The base URL the reader's raw Koios calls go to (spec §4.4.1) — only meaningful when on Koios. */
export function koiosBaseUrl(): string | undefined {
  const kind = (import.meta.env.VITE_PROVIDER as string | undefined) ?? "koios";
  if (kind !== "koios") return undefined;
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
