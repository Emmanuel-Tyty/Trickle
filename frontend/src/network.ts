import { NETWORK } from "./config.js";

/** The `NetworkInput` Mesh's `TxBuilder` needs — no devnet case in a browser, so this is just the name. */
export async function resolveClaimNetwork(): Promise<"preview" | "preprod" | "mainnet"> {
  return NETWORK;
}
