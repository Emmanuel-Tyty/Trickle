import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineConfig(() => {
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
      // crash site. `transformMixedEsModules` alone wasn't enough — still
      // reproduced on a real deployed build (confirmed directly, same
      // "Class extends value undefined" crash). `strictRequires: true`
      // makes `@rollup/plugin-commonjs` wrap every CJS module in a real
      // lazy function closure (matching Node's actual `require` semantics)
      // instead of hoisting/statically reordering — the circular pair then
      // resolves correctly because neither side's export is read before
      // it's actually called, same as it would under plain Node.
      commonjsOptions: { transformMixedEsModules: true, strictRequires: true },
    },
  };
});
