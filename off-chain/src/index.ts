// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { createStreamParts, claimStreamParts } from "trickle-off-chain";
//
// Node-only helpers (reading the blueprint from disk, building a wallet from
// environment variables, reading/writing deployments/<network>.json) live
// behind the "trickle-off-chain/node" subpath so they never reach a browser
// bundle — a frontend passes its own CIP-30 wallet and builds transactions
// with these exports directly.
export * from "./contract.js";
export * from "./sid.js";
export * from "./stream_address.js";
export * from "./trickle_blueprint.js";
export * from "./datum.js";
export * from "./create_stream.js";
export * from "./create_streams.js";
export * from "./claim.js";
export * from "./recover.js";
export * from "./read_streams.js";
