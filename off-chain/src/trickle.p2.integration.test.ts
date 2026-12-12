import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, output, TxBuilder, YaciProvider } from "@meshsdk/core";
import { slotStart, vestingDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { claimStreamParts } from "./claim.js";
import { hasBundledBlueprint } from "./contract.js";
import { createStreamsParts } from "./create_streams.js";
import { streamDatum } from "./datum.js";
import { registerTrickle } from "./deploy.js";
import { recoverStreamParts } from "./recover.js";
import { resolveNetwork } from "./node.js";
import { deriveSid } from "./sid.js";
import { streamAddress } from "./stream_address.js";
import { trickleScriptHash } from "./trickle_blueprint.js";

// P2 milestone (spec/trickle.md §3, Phase 3, tests 2/7/10/11): bulk create,
// recovery, a different-datum lookalike, and claiming two streams held by
// the same wallet in one tx. Multi-asset (test 3) is proven at the unit
// level instead (create_streams.test.ts) — minting a throwaway test token
// just to exercise ordinary multi-asset Cardano mechanics (not anything
// Trickle-specific) isn't worth the extra devnet setup here. §4.4.1's
// canonical-datum authenticity logic (read_streams.ts) is Koios-specific
// and is proven directly against real preprod data (unit tests + a live
// probe) — Yaci devnet has no Koios, only a Blockfrost-compatible API, so
// this file checks the *on-chain mechanics* lookalikes rely on (never
// reclaimable by their funder; never block the real holder's claim) rather
// than the off-chain reader.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60, ms = 1000): Promise<T> {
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
      // not indexed yet
    }
    await wait(ms);
  }
  throw new Error(`tx ${txHash} was not confirmed on the devnet in time`);
}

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
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await topupWithRetry(provider, address, "10");
  await topupWithRetry(provider, address, "10000");
  await poll(() => provider.fetchAddressUTxOs(address), (utxos) => utxos.length >= 2);
  return wallet;
}

(canRun ? describe : describe.skip)("Trickle P2: bulk create, recovery, lookalikes on a Yaci devnet", () => {
  it("creates a batch of 3, recovers one, claims two held by the same wallet in one tx, and a lookalike doesn't block it", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );

    const alice = await freshFundedWallet(provider); // sender/locker
    const carol = await freshFundedWallet(provider); // holds streams 1 and 2's receipts
    const stranger = await freshFundedWallet(provider); // funds the lookalike, gets nothing back
    const aliceAddress = await alice.getChangeAddress();
    const { pubKeyHash: alicePkh } = deserializeAddress(aliceAddress);
    const carolAddress = await carol.getChangeAddress();

    // --- Deploy (idempotent). ---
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

    // --- Test 2: a batch of 3 streams in one tx. Row 0 has its own short
    // schedule (test 7's recovery). Rows 1 and 2 both go to Carol (test 11). ---
    const createBuilder = new TxBuilder({ network, provider });
    const { utxos: aliceUtxos } = await createBuilder.readPayer(alice);
    const seed = aliceUtxos[0];
    if (seed === undefined) throw new Error("Alice's wallet has no UTxOs");

    const startTime = Date.now();
    const endTime = startTime + 20_000;

    const rows = [
      {
        // Its own short schedule, independent of the 20s one below: ends
        // and becomes recoverable quickly, so the recovery test doesn't
        // need to wait out the full batch's schedule too.
        recipientAddress: aliceAddress,
        vesting: [{ policyId: "", assetName: "", total: 5_000_000n }],
        startTime,
        endTime: startTime + 3_000,
        recoveryTime: startTime + 6_000,
      },
      {
        recipientAddress: carolAddress,
        vesting: [{ policyId: "", assetName: "", total: 8_000_000n }],
        startTime,
        endTime,
      },
      {
        recipientAddress: carolAddress,
        vesting: [{ policyId: "", assetName: "", total: 5_000_000n }],
        startTime,
        endTime,
      },
    ];

    const create = await createBuilder.build(
      createStreamsParts({ seed, lockerPubKeyHash: alicePkh, rows, networkId: 0 }),
      { payer: alice },
    );
    await create.sign();
    await create.submit();
    await confirmed(provider, create.txHash);

    const sids = [0, 1, 2].map((i) => deriveSid(seed, i));
    const addrs = sids.map((sid) => streamAddress(sid, 0));
    const h = trickleScriptHash();

    const vestingUtxos = await Promise.all(
      addrs.map((addr) => poll(() => provider.fetchAddressUTxOs(addr), (u) => u.length >= 1).then((u) => u[0]!)),
    );

    const datums = rows.map((row) =>
      streamDatum({
        lockerPubKeyHash: alicePkh,
        vesting: row.vesting,
        startTime: row.startTime,
        endTime: row.endTime,
        recoveryTime: row.recoveryTime,
      }),
    );

    // --- Test 10: a different-datum lookalike at stream 1's address,
    // funded by `stranger`, with `stranger` as its own locker and its own
    // early recoveryTime. It can only ever pay the real holder (Carol) or
    // revert to `stranger` after `stranger`'s own recoveryTime — never
    // sneak back to anyone else, and it never blocks Carol's real claim. ---
    const lookalikeDatum = streamDatum({
      lockerPubKeyHash: deserializeAddress(await stranger.getChangeAddress()).pubKeyHash,
      vesting: [{ policyId: "", assetName: "", total: 2_000_000n }],
      startTime,
      endTime: startTime + 3_000, // its own short schedule, same idea as row 0 above
      recoveryTime: startTime + 6_000,
    });
    const lookalikeBuilder = new TxBuilder({ network, provider });
    const lookalikeTx = await lookalikeBuilder.build(
      [
        output({
          address: addrs[1]!,
          value: { lovelace: 2_000_000n },
          datum: { type: "inline", data: vestingDatumToData(lookalikeDatum) },
        }),
      ],
      { payer: stranger },
    );
    await lookalikeTx.sign();
    await lookalikeTx.submit();
    await confirmed(provider, lookalikeTx.txHash);

    const addr1WithLookalike = await poll(() => provider.fetchAddressUTxOs(addrs[1]!), (u) => u.length >= 2);
    expect(addr1WithLookalike).toHaveLength(2);
    const realStream1Utxo = addr1WithLookalike.find((u) => u.output.dataHash === vestingUtxos[1]!.output.dataHash)!;

    // --- Test 11: Carol claims streams 1 and 2 (different sids, same
    // wallet) in one transaction. The lookalike at stream 1's address is
    // simply not Carol's receipt's business — `withdraw.satisfied` only
    // ever looks at the real stream's own sid. ---
    const carolUtxosForReceipts = await poll(
      () => provider.fetchAddressUTxOs(carolAddress),
      (u) => u.some((x) => x.output.amount.some((a) => a.unit === h + sids[1]!)) &&
        u.some((x) => x.output.amount.some((a) => a.unit === h + sids[2]!)),
    );
    const carolReceipt1 = carolUtxosForReceipts.find((x) => x.output.amount.some((a) => a.unit === h + sids[1]!))!;
    const carolReceipt2 = carolUtxosForReceipts.find((x) => x.output.amount.some((a) => a.unit === h + sids[2]!))!;

    await wait(5_000); // partway through the 20s schedule — partial claims, both

    const multiClaimBuilder = new TxBuilder({ network, provider });
    const multiValidFrom = slotStart(multiClaimBuilder, Date.now());
    const combinedClaimParts = [
      ...claimStreamParts({ vestingUtxo: realStream1Utxo, datum: datums[1]!, receiptUtxo: carolReceipt1, validFrom: multiValidFrom }),
      ...claimStreamParts({ vestingUtxo: vestingUtxos[2]!, datum: datums[2]!, receiptUtxo: carolReceipt2, validFrom: multiValidFrom }),
    ];
    // Two separate claimStreamParts calls each add their own "validity"
    // and withdraw-0 "withdrawal" part, but a tx holds only one validity
    // interval and the withdraw-0 for Script(H) is identical either way
    // (W1/W2 are checked per Trickle input regardless) — keep one of each.
    const seenKinds = new Set<string>();
    const multiClaimPartsDeduped = combinedClaimParts.flat(Infinity).filter((p) => {
      const kind = (p as { kind?: string })?.kind;
      if (kind !== "validity" && kind !== "withdrawal") return true;
      if (seenKinds.has(kind)) return false;
      seenKinds.add(kind);
      return true;
    });
    const multiClaim = await multiClaimBuilder.build(multiClaimPartsDeduped, { payer: carol });
    await multiClaim.sign();
    await multiClaim.submit();
    await confirmed(provider, multiClaim.txHash);

    // Both claims left a continuation (partial, before endTime).
    const addr1After = await provider.fetchAddressUTxOs(addrs[1]!);
    const addr2After = await provider.fetchAddressUTxOs(addrs[2]!);
    expect(addr1After.length, "stream 1's continuation remains").toBeGreaterThanOrEqual(1);
    expect(addr2After.length, "stream 2's continuation remains").toBeGreaterThanOrEqual(1);
    // The lookalike is still there too, untouched by Carol's claim.
    expect(addr1After.some((u) => u.output.dataHash !== vestingUtxos[1]!.output.dataHash)).toBe(true);

    // --- Test 7: recover stream 0 after its (short) recoveryTime. ---
    await wait(Math.max(0, rows[0]!.recoveryTime! - Date.now()) + 2_000);
    const recoverBuilder = new TxBuilder({ network, provider });
    const recoverValidFrom = slotStart(recoverBuilder, Date.now());
    const recover = await recoverBuilder.build(
      recoverStreamParts({ vestingUtxo: vestingUtxos[0]!, datum: datums[0]!, validFrom: recoverValidFrom }),
      { payer: alice },
    );
    await recover.sign();
    await recover.submit();
    await confirmed(provider, recover.txHash);

    const addr0After = await provider.fetchAddressUTxOs(addrs[0]!);
    expect(addr0After, "recovery leaves nothing at the stream's address").toHaveLength(0);
  }, 180_000);
});
