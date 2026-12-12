import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

function koiosHost(network: string): string {
  return network === "mainnet" ? "api" : network === "preview" || network === "preprod" ? network : "preprod";
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const network = env.VITE_NETWORK || "preprod";
  const koiosApiKey = env.VITE_KOIOS_API_KEY?.trim();

  return {
    // Mesh's dependency chain (cardano-sdk crypto libs, several layers deep
    // through the `file:`-linked trickle-off-chain package) needs real
    // Node-builtin polyfills — `global`, `process`, `crypto.pbkdf2Sync`,
    // `events`, `util`, `buffer` all surfaced one at a time when missing.
    // `vite-plugin-node-polyfills` auto-injects shim *imports* into every
    // transformed file; those imports only resolve if the shim package is
    // installed in *that file's own* node_modules tree — which is why it's
    // installed in trickle-off-chain's own package.json too, not just here.
    plugins: [react(), nodePolyfills()],
    server: {
      port: 5173,
      // Koios's actual GET/POST responses never carry
      // Access-Control-Allow-Origin (only its OPTIONS preflight does —
      // confirmed directly with curl against preprod.koios.rest), so the
      // browser blocks every real call with a bare "Network Error". Routing
      // through the dev server's own proxy sidesteps CORS entirely, since
      // the browser only ever talks to its own origin; config.ts points
      // both the KoiosProvider and the raw reader fetches
      // (read_streams.ts) at `/koios-api` for this reason. Dev-only — this
      // doesn't help a production build, but `just frontend` runs `vite dev`.
      proxy: {
        "/koios-api": {
          target: `https://${koiosHost(network)}.koios.rest/api/v1`,
          changeOrigin: true,
          rewrite: (path: string) => path.replace(/^\/koios-api/, ""),
          // Mesh's single-arg `KoiosProvider(baseUrl)` constructor (used so
          // the browser can pass this same-origin proxy path) always sets
          // `Authorization: Bearer undefined` when no key was given — Koios
          // silently ignored that over a direct connection, but once CORS
          // is no longer blocking the request outright, Koios 403s on the
          // garbage header. Replace it with a real key if one is
          // configured, or strip it entirely so the request reaches
          // Koios's public tier unauthenticated, same as the no-key case
          // ever worked before this proxy existed.
          configure: (proxy) => {
            proxy.on("proxyReq", (proxyReq) => {
              if (koiosApiKey) {
                proxyReq.setHeader("Authorization", `Bearer ${koiosApiKey}`);
              } else {
                proxyReq.removeHeader("Authorization");
              }
            });
          },
        },
      },
    },
    // The plugin's own aliasing doesn't reach modules several `node_modules`
    // levels deep inside trickle-off-chain's dependency tree (e.g.
    // `hash-base`'s own `readable-stream` importing `events`) — confirmed
    // directly: without this, dev logs "events has been externalized" and
    // the production bundle crashes with "Class extends value undefined is
    // not a constructor" (an `EventEmitter` subclass extending `undefined`).
    // Real packages installed in both this project and trickle-off-chain's
    // own node_modules (same fix as crypto/stream above) make the alias
    // resolvable regardless of which nested package does the importing.
    resolve: {
      alias: {
        events: "events",
        util: "util",
      },
    },
    build: {
      // Works around a circular-require ordering issue surfaced only in the
      // production build (not `vite dev`): `@harmoniclabs/cbor`'s own
      // `SubCborRef` extends `CborString` from a sibling module whose CJS
      // export isn't populated yet at that point under Rollup's default
      // commonjs interop — confirmed via the exact bundled code at the
      // crash site.
      commonjsOptions: { transformMixedEsModules: true },
    },
  };
});
