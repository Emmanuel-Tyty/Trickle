import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, TxBuilder, YaciProvider } from "@meshsdk/core";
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

// P0 milestone (spec/trickle.md §3, Phase 3): deploy → create ONE stream →
// partial claim by the recipient. Gated the same way as the gift card's own
// devnet e2e test (see contract.integration.test.ts) — runs only when a
// devnet is up and the on-chain blueprint is bundled; otherwise skips so
// `just test` stays green with no devnet.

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

/**
 * Yaci's faucet is a single wallet under the hood; two devnet e2e test
 * files topping up concurrently (vitest runs files in parallel by default,
 * and `contract.integration.test.ts` uses the same faucet) race on its own
 * UTxO and intermittently get "Topup failed" (confirmed directly — this is
 * the exact failure mode, not a code bug). Retry with backoff rather than
 * letting that transient race fail the whole test.
 */
async function topupWithRetry(
  provider: YaciProvider,
  address: string,
  ada: string,
  tries = 5,
): Promise<void> {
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
  await topupWithRetry(provider, address, "10"); // collateral
  await topupWithRetry(provider, address, "10000"); // funds
  await poll(() => provider.fetchAddressUTxOs(address), (utxos) => utxos.length >= 2);
  return wallet;
}

(canRun ? describe : describe.skip)("Trickle P0: deploy, create, partial claim on a Yaci devnet", () => {
  it("registers Script(H), creates one stream, and partially claims it", async () => {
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

    const sender = await freshFundedWallet(provider);
    const recipient = await freshFundedWallet(provider);
    const senderAddress = await sender.getChangeAddress();
    const recipientAddress = await recipient.getChangeAddress();
    const { pubKeyHash: senderPkh } = deserializeAddress(senderAddress);

    // --- Deploy: register Script(H)'s stake credential. ---
    // Idempotent by tolerating the ledger's own rejection, not by asking
    // the chain first: Yaci Store's `/accounts` endpoint returns a zeroed
    // 200 for any reward address, registered or not, so it can't tell us
    // whether this already happened (confirmed directly against a real
    // devnet — see deploy.ts's `isTrickleRegistered` warning). A devnet
    // carried over from a prior run may already have this registered; if
    // so, the ledger rejects the duplicate registration certificate and we
    // just move on.
    const deployBuilder = new TxBuilder({ network, provider });
    const deploy = await deployBuilder.build([registerTrickle()], { payer: sender });
    await deploy.sign();
    try {
      await deploy.submit();
      await confirmed(provider, deploy.txHash);
    } catch (e) {
      const message = String((e as { cause?: unknown })?.cause ?? e);
      // The real Conway ledger tag, confirmed against a live devnet
      // rejection: "StakeKeyRegisteredDELEG" — not the more guessable
      // "AlreadyRegistered" naming.
      if (!/StakeKeyRegisteredDELEG/.test(message)) throw e;
    }

    // --- Create one stream, 10 ada vesting over a short window. ---
    const createBuilder = new TxBuilder({ network, provider });
    const { utxos: senderUtxos } = await createBuilder.readPayer(sender);
    const seed = senderUtxos[0];
    if (seed === undefined) throw new Error("sender wallet has no UTxOs");

    const startTime = Date.now();
    const endTime = startTime + 20_000; // 20s — short enough for a fast test
    const vesting = [{ policyId: "", assetName: "", total: 10_000_000n }];

    const create = await createBuilder.build(
      createStreamParts({
        seed,
        recipientAddress,
        lockerPubKeyHash: senderPkh,
        vesting,
        startTime,
        endTime,
        networkId: 0,
      }),
      { payer: sender },
    );
    await create.sign();
    await create.submit();
    await confirmed(provider, create.txHash);

    const sid = deriveSid(seed, 0);
    const streamAddr = streamAddress(sid, 0);

    const vestingUtxo = (
      await poll(() => provider.fetchAddressUTxOs(streamAddr), (utxos) => utxos.length >= 1)
    )[0];
    expect(vestingUtxo, "the create tx should produce a stream UTxO").toBeDefined();

    const receiptUnit = trickleScriptHash() + sid;
    const receiptUtxo = (
      await poll(
        () => provider.fetchAddressUTxOs(recipientAddress),
        (utxos) => utxos.some((u) => u.output.amount.some((a) => a.unit === receiptUnit)),
      )
    ).find((u) => u.output.amount.some((a) => a.unit === receiptUnit));
    expect(receiptUtxo, "the recipient should hold the receipt").toBeDefined();

    // Wait partway through the schedule so the claim is genuinely partial.
    await wait(8_000);

    // --- Partial claim by the recipient. ---
    const datum = streamDatum({
      lockerPubKeyHash: senderPkh,
      vesting,
      startTime,
      endTime,
    });
    const claimBuilder = new TxBuilder({ network, provider });
    const validFrom = slotStart(claimBuilder, Date.now());
    const claim = await claimBuilder.build(
      claimStreamParts({
        vestingUtxo: vestingUtxo!,
        datum,
        receiptUtxo: receiptUtxo!,
        validFrom,
      }),
      { payer: recipient },
    );
    await claim.sign();
    await claim.submit();
    await confirmed(provider, claim.txHash);
    expect(claim.txHash).toMatch(/^[0-9a-f]{64}$/);

    // Before endTime, a continuation must remain at the stream's address.
    const remaining = await provider.fetchAddressUTxOs(streamAddr);
    expect(remaining.length, "a partial claim must leave a continuation").toBeGreaterThanOrEqual(1);
  }, 180_000);
});
