import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deserializeAddress, TxBuilder } from "@meshsdk/core";
import { slotStart, vestedQuantity } from "@contracts-library/meshjs";
import { claimStreamParts, trickleScriptHash } from "trickle-off-chain";

import { blockfrostRest, createAppProvider, explorerTxUrl, NETWORK, NETWORK_ID } from "../config.js";
import type { BlockfrostRest } from "../queries.js";
import { resolveClaimNetwork } from "../network.js";
import { DataStatusBanner } from "../DataStatusBanner.js";
import { activePending, recordPending } from "../pendingActions.js";
import {
  canonicalStreamsBulkQueryOptions,
  claimableReceiptUnitsQueryOptions,
  claimHistoryQueryOptions,
  queryKeys,
  retryBuild,
  sidPositionKey,
  waitForSidConfirmed,
} from "../queries.js";
import type { WalletState } from "../wallet.js";

type RowStatus = "idle" | "claiming" | "claimed" | "error";

/** A compact "N claims" badge for a card's header row — shares its query (and cache entry) with `ClaimHistory` below it, so this costs no extra network call. */
function ClaimCountBadge({ sid, rest, networkId }: { sid: string; rest: BlockfrostRest; networkId: 0 | 1 }) {
  const { data } = useQuery(claimHistoryQueryOptions(rest, sid, networkId));
  if (!data || data.length === 0) return null;
  return (
    <span className="rounded-full bg-line px-2 py-0.5 text-xs font-medium text-text-muted">
      {data.length} claim{data.length === 1 ? "" : "s"}
    </span>
  );
}

/** Permanent, chain-sourced record of every past claim on this receipt — unlike the 10-minute pending log, this survives reloads and never forgets. */
function ClaimHistory({ sid, rest, networkId }: { sid: string; rest: BlockfrostRest; networkId: 0 | 1 }) {
  const { data, isLoading, isError } = useQuery(claimHistoryQueryOptions(rest, sid, networkId));
  if (isLoading) return <p className="mt-3 text-xs text-text-muted">Checking for previous claims…</p>;
  if (isError) return null;
  if (!data || data.length === 0) return null;
  return (
    <div className="mt-3">
      <p className="text-xs font-medium text-text-muted">Previous claims ({data.length})</p>
      <ul className="mt-1 flex flex-col gap-1">
        {data.map((c) => (
          <li key={c.txHash} className="flex items-baseline justify-between gap-2 text-xs text-text-muted">
            <span>{new Date(c.blockTime * 1000).toLocaleString()}</span>
            <a href={explorerTxUrl(c.txHash)} target="_blank" rel="noreferrer" className="underline">
              {c.txHash.slice(0, 12)}…
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function formatAda(lovelace: bigint): string {
  return (Number(lovelace) / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function timeLeft(ms: number): string {
  if (ms <= 0) return "now";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export function ClaimScreen({ wallet }: { wallet: WalletState }) {
  const queryClient = useQueryClient();
  const [now, setNow] = useState(Date.now());
  const [rowStatus, setRowStatus] = useState<Record<string, { status: RowStatus; message?: string; txHash?: string }>>(
    {},
  );

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const provider = createAppProvider();
  const rest = blockfrostRest();
  const myPkh = wallet.address ? deserializeAddress(wallet.address).pubKeyHash : undefined;
  const recentlyClaimed = myPkh ? activePending(myPkh).filter((a) => a.kind === "claim") : [];

  const unitsQuery = useQuery({
    ...claimableReceiptUnitsQueryOptions(() => wallet.wallet!.getBalance(), wallet.address ?? "", NETWORK_ID),
    enabled: !!wallet.wallet && !!wallet.address,
  });

  const canonicalQuery = useQuery({
    ...canonicalStreamsBulkQueryOptions(rest, unitsQuery.data ?? [], NETWORK_ID),
    enabled: !!unitsQuery.data,
  });
  const canonicalResults = canonicalQuery.data ?? [];

  const streams = canonicalResults.filter(
    (d): d is Extract<typeof d, { status: "ok" }> => d.status === "ok",
  );

  // "spent" (fully claimed/recovered) is the chain-confirmed, permanent
  // record — unlike the local pending log (10-minute TTL, lost on a
  // cleared cache or a different browser), this is sourced from the
  // cached-forever canonical query itself, so it survives all of that. The
  // pending log still carries the tx hash for a little while right after
  // claiming, which this doesn't track long-term, so both are shown.
  const spentSids = new Set(canonicalResults.filter((d) => d.status === "spent").map((d) => d.sid));

  const claim = useMutation({
    mutationFn: async (stream: (typeof streams)[number]) => {
      if (!wallet.wallet) throw new Error("No wallet connected.");
      const h = trickleScriptHash();
      const receiptUnit = h + stream.sid;
      const utxos = await wallet.wallet.getUtxos();
      const receiptUtxo = utxos.find((u) => u.output.amount.some((a) => a.unit === receiptUnit));
      if (!receiptUtxo) throw new Error("This wallet no longer holds the receipt.");

      const network = await resolveClaimNetwork();
      const builder = new TxBuilder({ network, provider });
      // A margin below the wall clock (spec §3.2) — submission latency and
      // minor clock drift can otherwise push the lower bound ahead of the
      // real chain tip by the time the tx lands. Capped the same way the
      // enable-check above is, so a short demo stream's claim never uses a
      // margin that pushes its own validFrom before startTime.
      const windowMs = stream.datum.endTime - stream.datum.startTime;
      const validFromMargin = Math.min(60_000, windowMs / 4);
      const validFrom = slotStart(builder, Date.now() - validFromMargin);
      const built = await retryBuild(() =>
        builder.build(
          claimStreamParts({ vestingUtxo: stream.vestingUtxo, datum: stream.datum, receiptUtxo, validFrom }),
          { payer: wallet.wallet! },
        ),
      );
      const signed = await wallet.wallet.signTx(built.tx);
      const txHash = await wallet.wallet.submitTx(signed);
      return { sid: stream.sid, txHash };
    },
    onMutate: (stream) => setRowStatus((s) => ({ ...s, [stream.sid]: { status: "claiming" } })),
    onSuccess: async ({ sid, txHash }, stream) => {
      // Stay disabled ("claiming") through confirmation, not just through
      // submission — otherwise the button re-enables the moment `submitTx`
      // returns, and a quick second click can race the same stale UTxO
      // this wait is meant to resolve before anything reuses it.
      if (myPkh) recordPending(myPkh, { kind: "claim", sid, txHash, submittedAt: Date.now() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.claimHistory(sid, NETWORK_ID) });
      await waitForSidConfirmed(
        queryClient,
        rest,
        unitsQuery.data ?? [],
        NETWORK_ID,
        sid,
        sidPositionKey(stream),
      );
      setRowStatus((s) => ({ ...s, [sid]: { status: "claimed", txHash } }));
    },
    onError: (e, stream) =>
      setRowStatus((s) => ({
        ...s,
        [stream.sid]: { status: "error", message: e instanceof Error ? e.message : "Claim failed." },
      })),
  });

  const loading = unitsQuery.isLoading || canonicalQuery.isLoading;
  const loadError = unitsQuery.error instanceof Error ? unitsQuery.error.message : undefined;

  if (!wallet.address) {
    return (
      <section aria-labelledby="claim-heading">
        <h2 id="claim-heading" className="font-display text-2xl font-medium">
          Claim
        </h2>
        <p className="mt-3 max-w-[60ch] text-text-muted">
          Connect a wallet holding a Trickle receipt to see what you can claim.
        </p>
      </section>
    );
  }

  if (wallet.networkOk === false) {
    return (
      <section aria-labelledby="claim-heading">
        <h2 id="claim-heading" className="font-display text-2xl font-medium">
          Claim
        </h2>
        <p className="mt-3 max-w-[60ch] text-danger">
          Your wallet is on the wrong network. Switch to {NETWORK} and reconnect.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="claim-heading">
      <h2 id="claim-heading" className="font-display text-2xl font-medium">
        Claim
      </h2>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[60ch] text-text-muted">
          Receipts in your wallet, and what&rsquo;s vested so far.
        </p>
        <button
          type="button"
          onClick={() => {
            void unitsQuery.refetch();
            // `canonicalQuery` caches settled results forever (staleTime:
            // Infinity) — a plain `refetch()` bypasses that and re-checks
            // chain state directly, so a counterparty's claim/recover
            // elsewhere shows up here without a manual cache clear.
            void canonicalQuery.refetch();
          }}
          disabled={unitsQuery.isFetching}
          className="cursor-pointer rounded-sm border border-line px-3 py-1.5 text-sm font-medium transition-colors duration-150 hover:bg-bg disabled:cursor-default disabled:opacity-60"
        >
          {unitsQuery.isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <DataStatusBanner />

      {loading && streams.length === 0 && (
        <p className="mt-6 text-sm text-text-muted">
          {unitsQuery.isLoading
            ? "Finding receipts in your wallet…"
            : `Checking ${(unitsQuery.data ?? []).length} receipt${(unitsQuery.data ?? []).length === 1 ? "" : "s"} on-chain…`}
        </p>
      )}
      {loadError && (
        <p className="mt-6 rounded-[var(--radius-sm)] bg-danger px-4 py-3 text-sm text-white">
          {loadError}
        </p>
      )}
      {!loading && !loadError && streams.length === 0 && recentlyClaimed.length === 0 && (
        <p className="mt-6 text-sm text-text-muted">
          No Trickle receipts found in this wallet.
        </p>
      )}
      {loading && streams.length > 0 && (
        <p className="mt-6 text-sm text-text-muted">Loading the rest of your receipts…</p>
      )}

      <ul className="mt-6 flex flex-col gap-4">
        {streams.map((stream) => {
          const totalAda = stream.datum.vesting.find((a) => a.policyId === "")?.total ?? 0n;
          const vestedAda = vestedQuantity(totalAda, stream.datum.startTime, stream.datum.endTime, now);
          // The tx itself uses `now - 60_000` as its validity lower bound
          // (spec §3.2, mirrored in the mutation below) — enabling Claim
          // off plain `now` lets a user pay fees to submit a claim the
          // validator computes as 0 vested at that earlier bound, right
          // after `startTime`. Gating on the same basis the tx actually
          // uses keeps the button accurate to what will really happen.
          //
          // A flat 60s margin breaks this on a *short* demo stream though —
          // confirmed directly: on a window under a couple of minutes, "now
          // - 60s" can still land before `startTime` even when the wall
          // clock shows the stream mostly or fully vested, leaving Claim
          // disabled almost the entire window. Capping the margin at a
          // quarter of the stream's own duration keeps the real 60s safety
          // margin for normal (multi-minute+) streams while scaling it down
          // for short ones instead of swallowing the whole window.
          const windowMs = stream.datum.endTime - stream.datum.startTime;
          const validFromMargin = Math.min(60_000, windowMs / 4);
          const vestedAtValidFrom = vestedQuantity(totalAda, stream.datum.startTime, stream.datum.endTime, now - validFromMargin);
          const status = rowStatus[stream.sid]?.status ?? "idle";
          const fullyVested = now >= stream.datum.endTime;

          return (
            <li
              key={stream.sid}
              className="rounded-[var(--radius-lg)] border border-line bg-surface p-6"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <p className="font-mono text-sm text-text-muted">
                    {stream.sid.slice(0, 10)}…
                  </p>
                  <ClaimCountBadge sid={stream.sid} rest={rest} networkId={NETWORK_ID} />
                </div>
                <p className="text-sm text-text-muted">
                  {fullyVested ? "fully vested" : `ends in ${timeLeft(stream.datum.endTime - now)}`}
                </p>
              </div>
              <p className="mt-2 font-display text-3xl">
                {formatAda(vestedAda)} <span className="text-base text-text-muted">/ {formatAda(totalAda)} ADA vested</span>
              </p>
              <div className="mt-4 flex items-center gap-3">
                <button
                  type="button"
                  disabled={status === "claiming" || vestedAtValidFrom === 0n}
                  onClick={() => claim.mutate(stream)}
                  className="cursor-pointer rounded-[var(--radius-sm)] bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-strong disabled:cursor-default disabled:bg-line disabled:text-text-muted"
                >
                  {status === "claiming" ? "Claiming…" : fullyVested ? "Claim all" : "Claim vested"}
                </button>
                {status === "claimed" && (
                  <p className="text-sm text-accent-strong">
                    Claimed —{" "}
                    {rowStatus[stream.sid]?.txHash && (
                      <a
                        href={explorerTxUrl(rowStatus[stream.sid]!.txHash!)}
                        target="_blank"
                        rel="noreferrer"
                        className="underline hover:text-accent-strong"
                      >
                        {rowStatus[stream.sid]!.txHash!.slice(0, 12)}…
                      </a>
                    )}
                  </p>
                )}
                {status === "error" && (
                  <p className="text-sm text-danger">{rowStatus[stream.sid]?.message}</p>
                )}
              </div>
              <ClaimHistory sid={stream.sid} rest={rest} networkId={NETWORK_ID} />
            </li>
          );
        })}
      </ul>

      {(recentlyClaimed.length > 0 || spentSids.size > 0) && (
        <div className="mt-8">
          <h3 className="text-sm font-medium text-text-muted">Recently claimed</h3>
          <ul className="mt-3 flex flex-col gap-3">
            {/* One row per sid, not per claim — multiple claims on the same
                sid used to each get their own top-level row here (or, once
                10 minutes passed, collapse to a single unlinked "confirmed"
                line with no way to see earlier claims at all). ClaimHistory
                already pulls the full on-chain history for a sid, so that's
                the single source of truth here regardless of how many times
                it's been claimed or how long ago. */}
            {[...new Set([...recentlyClaimed.map((c) => c.sid), ...spentSids])].map((sid) => (
              <li key={sid} className="rounded-[var(--radius-lg)] border border-line bg-surface p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2">
                    <span className="font-mono text-text-muted">{sid.slice(0, 10)}…</span>
                    <ClaimCountBadge sid={sid} rest={rest} networkId={NETWORK_ID} />
                  </div>
                  <span className={spentSids.has(sid) ? "text-accent-strong" : "text-text-muted"}>
                    {spentSids.has(sid) ? "fully claimed" : "confirming…"}
                  </span>
                </div>
                <ClaimHistory sid={sid} rest={rest} networkId={NETWORK_ID} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
