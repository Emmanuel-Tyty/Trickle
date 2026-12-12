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

function koiosNetwork(network: Network): "preview" | "preprod" | "api" {
  return network === "mainnet" ? "api" : network;
}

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
  const apiKey = (import.meta.env.VITE_KOIOS_API_KEY as string | undefined)?.trim();
  return apiKey ? new KoiosProvider(koiosNetwork(NETWORK), apiKey) : new KoiosProvider(koiosNetwork(NETWORK));
}

/** The base URL the reader's raw Koios calls go to (spec §4.4.1) — only meaningful when on Koios. */
export function koiosBaseUrl(): string | undefined {
  const kind = (import.meta.env.VITE_PROVIDER as string | undefined) ?? "koios";
  if (kind !== "koios") return undefined;
  return `https://${koiosNetwork(NETWORK)}.koios.rest/api/v1`;
}
