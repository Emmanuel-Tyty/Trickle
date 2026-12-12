import { deserializeAddress, MeshWallet, TxBuilder } from "@meshsdk/core";
import { slotStart } from "@contracts-library/meshjs";

import { claimStreamParts } from "./claim.js";
import { createStreamParts } from "./create_stream.js";
import { streamDatum } from "./datum.js";
import { registerTrickle } from "./deploy.js";
import { currentDeploymentRecord, readDeployment, writeDeployment } from "./deployment.js";
import { createProvider, loadEnv, resolveNetwork, topupOnDevnet } from "./node.js";
import { deriveSid } from "./sid.js";
import { streamAddress } from "./stream_address.js";
import { trickleScriptHash } from "./trickle_blueprint.js";
import { hasBundledBlueprint } from "./contract.js";

// Trickle's own CLI, separate from the gift-card example's cli.ts.
//
//   npx tsx src/trickle_cli.ts deploy
//   npx tsx src/trickle_cli.ts create-stream <recipientAddress> <lovelace> <durationSeconds>
//
// `deploy` is one-time per network: registers Script(H)'s stake credential
// and writes deployments/<network>.json (spec §4.5). `create-stream` is the
// demo/Phase-4 helper that creates one real stream (spec §3.1, single-row
// form). Reads the same shared env as the gift-card CLI (CARDANO_NETWORK,
// MNEMONIC, DEMETER_API_KEY / INDEXER_URL — see node.ts) since the
// connection seam is shared across every component.

const STAKE_KEY_REGISTERED =
  /StakeKeyRegisteredDELEG/; // confirmed against a real devnet rejection (spec/recon.md)

async function deploy(): Promise<void> {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(`Missing required configuration: ${env.missing.join(", ")}. See .env.example.`);
  }

  const existing = readDeployment(env.env.network);
  if (existing !== undefined) {
    console.log(`deployments/${env.env.network}.json already exists:`);
    console.log(JSON.stringify(existing, null, 2));
    console.log("Delete it first if you really want to re-run deploy.");
    return;
  }

  const provider = createProvider(env.env.provider);
  const wallet = new MeshWallet({
    networkId: env.env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.env.mnemonic },
  });
  await wallet.init();

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "10000");
  if (topped) console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);

  const network = await resolveNetwork(env.env, provider);
  const builder = new TxBuilder({ network, provider });

  const built = await builder.build([registerTrickle()], { payer: wallet });
  await built.sign();

  let registrationTxHash: string;
  try {
    await built.submit();
    registrationTxHash = built.txHash;
    console.log(`Registered Script(H)'s stake credential: ${registrationTxHash}`);
  } catch (e) {
    const message = String((e as { cause?: unknown })?.cause ?? e);
    if (!STAKE_KEY_REGISTERED.test(message)) throw e;
    console.log("Script(H)'s stake credential was already registered on this network.");
    registrationTxHash = "(already registered — no new tx)";
  }

  const record = currentDeploymentRecord(env.env.network, registrationTxHash);
  const path = writeDeployment(record);
  console.log(`Wrote ${path}:`);
  console.log(JSON.stringify(record, null, 2));
}

async function createStream(
  recipientAddress: string,
  lovelace: string,
  durationSeconds: string,
): Promise<void> {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(`Missing required configuration: ${env.missing.join(", ")}. See .env.example.`);
  }

  const provider = createProvider(env.env.provider);
  const wallet = new MeshWallet({
    networkId: env.env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.env.mnemonic },
  });
  await wallet.init();

  const network = await resolveNetwork(env.env, provider);
  const builder = new TxBuilder({ network, provider });
  const { utxos } = await builder.readPayer(wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("Deployer wallet has no UTxOs — fund it first.");

  const senderAddress = await wallet.getChangeAddress();
  const { pubKeyHash: lockerPubKeyHash } = deserializeAddress(senderAddress);

  const startTime = Date.now();
  const endTime = startTime + Number(durationSeconds) * 1000;

  const built = await builder.build(
    createStreamParts({
      seed,
      recipientAddress,
      lockerPubKeyHash,
      vesting: [{ policyId: "", assetName: "", total: BigInt(lovelace) }],
      startTime,
      endTime,
      networkId: env.env.networkId,
    }),
    { payer: wallet },
  );
  await built.sign();
  await built.submit();

  const sid = deriveSid(seed, 0);
  console.log(`Stream created: ${built.txHash}`);
  console.log(`  seed:          ${seed.txHash}#${seed.outputIndex}`);
  console.log(`  sid:           ${sid}`);
  console.log(`  stream address: ${streamAddress(sid, env.env.networkId)}`);
  console.log(`  recipient:      ${recipientAddress}`);
  console.log(`  vests ${lovelace} lovelace from ${new Date(startTime).toISOString()} to ${new Date(endTime).toISOString()}`);
}

/**
 * Claim a stream created by `create-stream`, using the same wallet
 * (MNEMONIC) that holds the receipt — the demo's receiver and sender are
 * the same deployer wallet, since there's no second preprod wallet for
 * this CLI to use. `seedTxHash`/`seedOutputIndex` are the seed
 * `create-stream` printed and spent — not recoverable generically from
 * `createTxHash` alone (Koios's `fetchTxInfo` doesn't return inputs/outputs
 * at all, confirmed directly against preprod), so passed through explicitly
 * instead of re-deriving it from the chain.
 */
async function claimStream(
  seedTxHash: string,
  seedOutputIndex: string,
  lovelace: string,
  startTimeMs: string,
  endTimeMs: string,
): Promise<void> {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(`Missing required configuration: ${env.missing.join(", ")}. See .env.example.`);
  }

  const provider = createProvider(env.env.provider);
  const wallet = new MeshWallet({
    networkId: env.env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.env.mnemonic },
  });
  await wallet.init();

  const sid = deriveSid({ txHash: seedTxHash, outputIndex: Number(seedOutputIndex) }, 0);

  const streamAddr = streamAddress(sid, env.env.networkId);
  const streamUtxos = await provider.fetchAddressUTxOs(streamAddr);
  const vestingUtxo = streamUtxos[0];
  if (vestingUtxo === undefined) throw new Error(`No UTxO at the stream address ${streamAddr}.`);

  const walletAddress = await wallet.getChangeAddress();
  const { pubKeyHash: lockerPubKeyHash } = deserializeAddress(walletAddress);
  const receiptUnit = trickleScriptHash() + sid;
  const walletUtxos = await provider.fetchAddressUTxOs(walletAddress);
  const receiptUtxo = walletUtxos.find((u) =>
    u.output.amount.some((a) => a.unit === receiptUnit),
  );
  if (receiptUtxo === undefined) {
    throw new Error(`This wallet does not hold the receipt (${receiptUnit}).`);
  }

  const datum = streamDatum({
    lockerPubKeyHash,
    vesting: [{ policyId: "", assetName: "", total: BigInt(lovelace) }],
    startTime: Number(startTimeMs),
    endTime: Number(endTimeMs),
  });

  const network = await resolveNetwork(env.env, provider);
  const builder = new TxBuilder({ network, provider });
  // A margin below the wall clock (spec §3.2): on a real network, submission
  // latency and minor clock drift can otherwise push the lower bound ahead
  // of the tip by the time the tx lands, rejected as
  // `OutsideValidityIntervalUTxO` — confirmed directly against preprod.
  const validFrom = slotStart(builder, Date.now() - 60_000);

  const built = await builder.build(
    claimStreamParts({ vestingUtxo, datum, receiptUtxo, validFrom }),
    { payer: wallet },
  );
  await built.sign();
  await built.submit();

  console.log(`Claimed: ${built.txHash}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "deploy":
      await deploy();
      break;
    case "create-stream":
      if (args.length < 3) {
        throw new Error("usage: create-stream <recipientAddress> <lovelace> <durationSeconds>");
      }
      await createStream(args[0]!, args[1]!, args[2]!);
      break;
    case "claim-stream":
      if (args.length < 5) {
        throw new Error(
          "usage: claim-stream <seedTxHash> <seedOutputIndex> <lovelace> <startTimeMs> <endTimeMs>",
        );
      }
      await claimStream(args[0]!, args[1]!, args[2]!, args[3]!, args[4]!);
      break;
    default:
      throw new Error(`Unknown command "${command}". Use: deploy | create-stream | claim-stream`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
