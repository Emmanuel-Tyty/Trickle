/**
 * `just mint-test-usd <address>` — mints a test stablecoin ("tUSD") to an
 * address so judges can try a multi-asset stream (spec §3.1 test 3: any
 * number of assets in one stream, not just lovelace). A plain pubkey-locked
 * native script policy (`ForgeScript.withOneSignature`), unrelated to
 * Trickle's own minting policy — this is just a convenience token, not part
 * of the protocol.
 *
 *   npx tsx src/mint_test_usd.ts <address> [amount]
 */
import { ForgeScript, mint, MeshWallet, output, resolveScriptHash, stringToHex, TxBuilder } from "@meshsdk/core";

import { createProvider, loadEnv, resolveNetwork } from "./node.js";

const ASSET_NAME = stringToHex("tUSD");
const DEFAULT_AMOUNT = "1000000000"; // 1,000 tUSD at 6 decimals

async function main(): Promise<void> {
  const [recipientAddress, amount = DEFAULT_AMOUNT] = process.argv.slice(2);
  if (!recipientAddress) {
    throw new Error("usage: mint-test-usd <address> [amount-in-smallest-unit]");
  }

  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")}. See .env.example.`);

  const provider = createProvider(env.env.provider);
  const wallet = new MeshWallet({
    networkId: env.env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.env.mnemonic },
  });
  await wallet.init();

  const minterAddress = await wallet.getChangeAddress();
  const policyScript = ForgeScript.withOneSignature(minterAddress);
  const policyId = resolveScriptHash(policyScript);
  const unit = policyId + ASSET_NAME;

  const network = await resolveNetwork(env.env, provider);
  const builder = new TxBuilder({ network, provider });
  const built = await builder.build(
    [
      mint.native({ script: policyScript, assets: { [ASSET_NAME]: BigInt(amount) } }),
      output({ address: recipientAddress, value: { lovelace: 1_500_000n, [unit]: BigInt(amount) } }),
    ],
    { payer: wallet },
  );
  await built.sign();
  await built.submit();

  console.log(`Minted ${amount} tUSD (policy ${policyId}) to ${recipientAddress}`);
  console.log(`  unit: ${unit}`);
  console.log(`  tx:   ${built.txHash}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
