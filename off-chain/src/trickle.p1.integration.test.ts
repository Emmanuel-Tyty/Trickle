import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, output, TxBuilder, YaciProvider } from "@meshsdk/core";
import { slotStart } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { claimStreamParts } from "./claim.js";
import { hasBundledBlueprint } from "./contract.js";
import { createStreamParts } from "./create_stream.js";
import { streamDatum } from "./datum.js";
import { registerTrickle } from "./deploy.js";
import { resolveNetwork } from "./node.js";
import { deriveSid } from "./sid.js";
import { streamAddress } from "./stream_address.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

// P1 milestone (spec/trickle.md §3, Phase 3, tests 5/6/8): the demo's real
// shape — Alice creates a stream for Bob, Bob sends the receipt to Carol,
// Carol claims (fully, after endTime); a claim with the wrong receipt is
// rejected; Bob can no longer claim once he's transferred the receipt away.
// Gated like the P0 test: runs only when a devnet is up and the blueprint
// is bundled.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

async function confirmed(provider: YaciProvider, txHash: string, tries = 60, ms = 1000): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      if (utxos.length > 0) return;
    } catch {
      // not indexed yet — keep waiting
    }
    await wait(ms);
  }
  throw new Error(`tx ${txHash} was not confirmed on the devnet in time`);
}

// See trickle.integration.test.ts for why this retries: Yaci's faucet is a
// single wallet, and concurrent devnet test files race on its own UTxO.
async function topupWithRetry(provider: YaciProvider, address: string, ada: string, tries = 5): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      await provider.addressTopup(address, ada);
      return;
    } catch (e) {
      if (i === tries - 1) throw e;
      await wait(1500 * (i + 1));
    }
  }
}

async function freshFundedWallet(provider: YaciProvider): Promise<MeshWallet> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await topupWithRetry(provider, address, "10");
  await topupWithRetry(provider, address, "10000");
  await poll(() => provider.fetchAddressUTxOs(address), (utxos) => utxos.length >= 2);
  return wallet;
}

(canRun ? describe : describe.skip)("Trickle P1: transfer, full claim, wrong receipt on a Yaci devnet", () => {
  it("Alice → Bob → Carol: Carol claims fully; a wrong receipt is rejected", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );

    const alice = await freshFundedWallet(provider);
    const bob = await freshFundedWallet(provider);
    const carol = await freshFundedWallet(provider);
    const aliceAddress = await alice.getChangeAddress();
    const bobAddress = await bob.getChangeAddress();
    const carolAddress = await carol.getChangeAddress();
    const { pubKeyHash: alicePkh } = deserializeAddress(aliceAddress);

    // --- Deploy (idempotent — tolerate "already registered"). ---
    const deployBuilder = new TxBuilder({ network, provider });
    const deploy = await deployBuilder.build([registerTrickle()], { payer: alice });
    await deploy.sign();
    try {
      await deploy.submit();
      await confirmed(provider, deploy.txHash);
    } catch (e) {
      const message = String((e as { cause?: unknown })?.cause ?? e);
      if (!/StakeKeyRegisteredDELEG/.test(message)) throw e;
    }

    // --- Alice creates a short stream for Bob. ---
    const createBuilder = new TxBuilder({ network, provider });
    const { utxos: aliceUtxos } = await createBuilder.readPayer(alice);
    const seed = aliceUtxos[0];
    if (seed === undefined) throw new Error("Alice's wallet has no UTxOs");

    const startTime = Date.now();
    const endTime = startTime + 10_000; // 10s — full claim test needs this to pass
    const vesting = [{ policyId: "", assetName: "", total: 10_000_000n }];

    const create = await createBuilder.build(
      createStreamParts({
        seed,
        recipientAddress: bobAddress,
        lockerPubKeyHash: alicePkh,
        vesting,
        startTime,
        endTime,
        networkId: 0,
      }),
      { payer: alice },
    );
    await create.sign();
    await create.submit();
    await confirmed(provider, create.txHash);

    const sid = deriveSid(seed, 0);
    const streamAddr = streamAddress(sid, 0);
    const receiptUnit = trickleScriptHash() + sid;

    const vestingUtxo = (
      await poll(() => provider.fetchAddressUTxOs(streamAddr), (utxos) => utxos.length >= 1)
    )[0];

    const bobReceiptUtxos = await poll(
      () => provider.fetchAddressUTxOs(bobAddress),
      (utxos) => utxos.some((u) => u.output.amount.some((a) => a.unit === receiptUnit)),
    );
    const bobReceiptUtxo = bobReceiptUtxos.find((u) =>
      u.output.amount.some((a) => a.unit === receiptUnit),
    );
    expect(bobReceiptUtxo, "Bob should hold the receipt right after creation").toBeDefined();

    // --- Bob sends the receipt to Carol: a plain wallet send, nothing
    // Trickle-specific to build (spec §3.4). ---
    const transferBuilder = new TxBuilder({ network, provider });
    const transfer = await transferBuilder.build(
      [output({ address: carolAddress, value: { lovelace: 1_500_000n, [receiptUnit]: 1n } })],
      { payer: bob },
    );
    await transfer.sign();
    await transfer.submit();
    await confirmed(provider, transfer.txHash);

    // Carol now holds the receipt (poll: the indexer's view of spent inputs
    // can trail the tx-existence check `confirmed()` already passed).
    const carolReceiptUtxo = (
      await poll(
        () => provider.fetchAddressUTxOs(carolAddress),
        (utxos) => utxos.some((u) => u.output.amount.some((a) => a.unit === receiptUnit)),
      )
    ).find((u) => u.output.amount.some((a) => a.unit === receiptUnit));
    expect(carolReceiptUtxo, "Carol should now hold the receipt").toBeDefined();

    // Bob no longer holds it — checked only once Carol's receipt is
    // confirmed indexed, so the same indexer snapshot reflects both sides.
    const bobUtxosAfter = await provider.fetchAddressUTxOs(bobAddress);
    expect(bobUtxosAfter.some((u) => u.output.amount.some((a) => a.unit === receiptUnit))).toBe(
      false,
    );

    const datum = streamDatum({ lockerPubKeyHash: alicePkh, vesting, startTime, endTime });

    // --- Test 8: a claim with the WRONG receipt (any non-receipt UTxO) is
    // rejected by the node, not just by our own off-chain logic. ---
    const { utxos: carolUtxos } = await new TxBuilder({ network, provider }).readPayer(carol);
    const notAReceipt = carolUtxos.find(
      (u) => !u.value || !Object.keys(u.value).some((unit) => unit === receiptUnit),
    );
    if (notAReceipt === undefined) throw new Error("Carol needs a plain, non-receipt UTxO for this check");

    const wrongClaimBuilder = new TxBuilder({ network, provider });
    const wrongValidFrom = slotStart(wrongClaimBuilder, Date.now());
    await expect(
      wrongClaimBuilder
        .build(
          claimStreamParts({
            vestingUtxo,
            datum,
            receiptUtxo: notAReceipt,
            validFrom: wrongValidFrom,
          }),
          { payer: carol },
        )
        .then((built) => built.sign())
        .then((built) => built.submit()),
    ).rejects.toThrow();

    // --- Carol claims fully, after endTime: no continuation remains. ---
    await wait(Math.max(0, endTime - Date.now()) + 2_000);

    const claimBuilder = new TxBuilder({ network, provider });
    const validFrom = slotStart(claimBuilder, Date.now());
    const claim = await claimBuilder.build(
      claimStreamParts({
        vestingUtxo,
        datum,
        receiptUtxo: carolReceiptUtxo!,
        validFrom,
      }),
      { payer: carol },
    );
    await claim.sign();
    await claim.submit();
    await confirmed(provider, claim.txHash);
    expect(claim.txHash).toMatch(/^[0-9a-f]{64}$/);

    const remaining = await provider.fetchAddressUTxOs(streamAddr);
    const stillAtStream = remaining.filter(
      (u) => u.input.txHash === vestingUtxo.input.txHash && u.input.outputIndex === vestingUtxo.input.outputIndex,
    );
    expect(stillAtStream, "a full claim after endTime leaves no continuation").toHaveLength(0);
  }, 180_000);
});
