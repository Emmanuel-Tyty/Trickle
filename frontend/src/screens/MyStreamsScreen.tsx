import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deserializeAddress, TxBuilder } from "@meshsdk/core";
import { slotStart, vestedQuantity } from "@contracts-library/meshjs";
import { recoverStreamParts } from "trickle-off-chain";

import { blockfrostRest, createAppProvider, explorerTxUrl, NETWORK, NETWORK_ID } from "../config.js";
import { resolveClaimNetwork } from "../network.js";
import { DataStatusBanner } from "../DataStatusBanner.js";
import { activePending, clearPending, recordPending } from "../pendingActions.js";
import {
  canonicalStreamsBulkQueryOptions,
  myStreamSidsQueryOptions,
  retryBuild,
  sidPositionKey,
  waitForSidConfirmed,
} from "../queries.js";
import type { WalletState } from "../wallet.js";

function formatAda(lovelace: bigint): string {
  return (Number(lovelace) / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function MyStreamsScreen({ wallet }: { wallet: WalletState }) {
  const queryClient = useQueryClient();
  const [now, setNow] = useState(Date.now());
  const [recovering, setRecovering] = useState<Record<string, { status: "pending" | "done" | "error"; txHash?: string; message?: string }>>({});

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const myPkh = wallet.address ? deserializeAddress(wallet.address).pubKeyHash : undefined;
  const provider = createAppProvider();
  const rest = blockfrostRest();

  const sidsQuery = useQuery({
    ...myStreamSidsQueryOptions(rest, NETWORK_ID),
    enabled: !!wallet.address,
  });

  const canonicalQuery = useQuery({
    ...canonicalStreamsBulkQueryOptions(rest, sidsQuery.data ?? [], NETWORK_ID),
    enabled: !!sidsQuery.data,
  });
  const canonicalResults = canonicalQuery.data ?? [];

  const myStreams = canonicalResults
    .filter((d): d is Extract<typeof d, { status: "ok" }> => d.status === "ok")
    .filter((d) => d.datum.locker.kind === "key" && d.datum.locker.hash === myPkh)
    .map((d) => {
      const lovelaceTotal = d.datum.vesting.find((a) => a.policyId === "")?.total ?? 0n;
      const lovelaceLocked = BigInt(
        d.vestingUtxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0",
      );
      return {
        sid: d.sid,
        datum: d.datum,
        vestingUtxo: d.vestingUtxo,
        lovelaceTotal,
        claimedSoFar: lovelaceTotal - lovelaceLocked,
      };
    });

  const confirmedSids = new Set(myStreams.map((s) => s.sid));
  const pending = myPkh
    ? activePending(myPkh).filter((a) => a.kind === "create" && !confirmedSids.has(a.sid))
    : [];
  useEffect(() => {
    if (!myPkh) return;
    for (const sid of confirmedSids) clearPending(myPkh, sid);
  }, [myPkh, canonicalResults.length, confirmedSids.size]);

  const recover = useMutation({
    mutationFn: async (stream: (typeof myStreams)[number]) => {
      if (!wallet.wallet) throw new Error("No wallet connected.");
      const network = await resolveClaimNetwork();
      const builder = new TxBuilder({ network, provider });
      const validFrom = slotStart(builder, Date.now() - 60_000);
      const built = await retryBuild(() =>
        builder.build(
          recoverStreamParts({ vestingUtxo: stream.vestingUtxo, datum: stream.datum, validFrom }),
          { payer: wallet.wallet! },
        ),
      );
      const signed = await wallet.wallet.signTx(built.tx);
      const txHash = await wallet.wallet.submitTx(signed);
      return { sid: stream.sid, txHash };
    },
    onMutate: (stream) => setRecovering((s) => ({ ...s, [stream.sid]: { status: "pending" } })),
    onSuccess: async ({ sid, txHash }, stream) => {
      // Stay "pending" (disabled) through confirmation, not just
      // submission — same race as the Claim button: re-enabling the
      // moment `submitTx` returns lets a quick second click reuse a UTxO
      // this wait is meant to resolve before anything else touches it.
      if (myPkh) recordPending(myPkh, { kind: "recover", sid, txHash, submittedAt: Date.now() });
      await waitForSidConfirmed(
        queryClient,
        rest,
        sidsQuery.data ?? [],
        NETWORK_ID,
        sid,
        sidPositionKey({ status: "ok", sid: stream.sid, datum: stream.datum, vestingUtxo: stream.vestingUtxo }),
      );
      setRecovering((s) => ({ ...s, [sid]: { status: "done", txHash } }));
    },
    onError: (e, stream) =>
      setRecovering((s) => ({
        ...s,
        [stream.sid]: { status: "error", message: e instanceof Error ? e.message : "Recovery failed." },
      })),
  });

  const loading = sidsQuery.isLoading || canonicalQuery.isLoading;
  const error = sidsQuery.error instanceof Error ? sidsQuery.error.message : undefined;

  if (!wallet.address) {
    return (
      <section aria-labelledby="mine-heading">
        <h2 id="mine-heading" className="font-display text-2xl font-medium">
          My streams
        </h2>
        <p className="mt-3 max-w-[60ch] text-text-muted">
          Connect the wallet you created streams from to manage them here.
        </p>
      </section>
    );
  }

  if (wallet.networkOk === false) {
    return (
      <section aria-labelledby="mine-heading">
        <h2 id="mine-heading" className="font-display text-2xl font-medium">
          My streams
        </h2>
        <p className="mt-3 max-w-[60ch] text-danger">
          Your wallet is on the wrong network. Switch to {NETWORK} and reconnect.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="mine-heading">
      <h2 id="mine-heading" className="font-display text-2xl font-medium">
        My streams
      </h2>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[60ch] text-text-muted">
          Streams you created. Recover what&rsquo;s left once a stream&rsquo;s recovery time has passed.
        </p>
        <button
          type="button"
          onClick={() => {
            void sidsQuery.refetch();
            // `canonicalQuery` caches settled results forever (staleTime:
            // Infinity) — a plain `refetch()` bypasses that and re-checks
            // chain state directly, so a counterparty's claim/recover
            // elsewhere shows up here without a manual cache clear.
            void canonicalQuery.refetch();
          }}
          disabled={sidsQuery.isFetching}
          className="cursor-pointer rounded-sm border border-line px-3 py-1.5 text-sm font-medium transition-colors duration-150 hover:bg-bg disabled:cursor-default disabled:opacity-60"
        >
          {sidsQuery.isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <DataStatusBanner />

      {loading && myStreams.length === 0 && pending.length === 0 && (
        <p className="mt-6 text-sm text-text-muted">
          {sidsQuery.isLoading
            ? "Finding every Trickle receipt…"
            : `Checking ${(sidsQuery.data ?? []).length} stream${(sidsQuery.data ?? []).length === 1 ? "" : "s"} on-chain…`}
        </p>
      )}
      {error && <p className="mt-6 rounded-sm bg-danger px-4 py-3 text-sm text-white">{error}</p>}
      {!loading && !error && myStreams.length === 0 && pending.length === 0 && (
        <p className="mt-6 text-sm text-text-muted">You haven&rsquo;t created any streams yet.</p>
      )}
      {/* The pending list renders instantly from localStorage, so it can show
          up well before the real on-chain streams finish their (network-bound)
          check — without this, that gap reads as "the rest just vanished"
          rather than "still loading." */}
      {loading && (myStreams.length > 0 || pending.length > 0) && (
        <p className="mt-6 text-sm text-text-muted">Loading the rest of your streams…</p>
      )}

      <ul className="mt-6 flex flex-col gap-4">
        {pending.map((p) => (
          <li key={p.sid} className="rounded-lg border border-line bg-surface p-6 opacity-70">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-mono text-sm text-text-muted">{p.sid.slice(0, 10)}…</p>
              <p className="text-sm text-text-muted">pending…</p>
            </div>
            <p className="mt-2 font-display text-3xl">
              {p.kind === "create" ? formatAda(p.lovelaceTotal) : "—"}{" "}
              <span className="text-base text-text-muted">just submitted, confirming on-chain</span>
            </p>
            {p.txHash && (
              <a
                href={explorerTxUrl(p.txHash)}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block text-sm text-text-muted underline"
              >
                {p.txHash.slice(0, 12)}…
              </a>
            )}
          </li>
        ))}
        {myStreams.map((stream) => {
          const vested = vestedQuantity(stream.lovelaceTotal, stream.datum.startTime, stream.datum.endTime, now);
          // Recover's own tx uses `now - 60_000` as its validity lower
          // bound (spec §3.2, mirrored in the mutation below) — gating the
          // button on plain `now > recoveryTime` lets it enable up to a
          // minute before the validator would actually accept the tx,
          // since the tx's own lower bound would still land at or before
          // `recoveryTime`. Add the same margin here so the button only
          // enables once the real tx would succeed.
          const recoverable = now - 60_000 > stream.datum.recoveryTime;
          const recState = recovering[stream.sid];

          return (
            <li key={stream.sid} className="rounded-lg border border-line bg-surface p-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-mono text-sm text-text-muted">{stream.sid.slice(0, 10)}…</p>
                <p className="text-sm text-text-muted">
                  {recoverable ? "recoverable" : now >= stream.datum.endTime ? "fully vested" : "vesting"}
                </p>
              </div>
              <p className="mt-2 font-display text-3xl">
                {formatAda(vested)}{" "}
                <span className="text-base text-text-muted">/ {formatAda(stream.lovelaceTotal)} ADA vested</span>
              </p>
              <p className="mt-1 text-sm text-text-muted">{formatAda(stream.claimedSoFar)} ADA claimed so far</p>
              {recoverable && (
                <div className="mt-4 flex items-center gap-3">
                  <button
                    type="button"
                    disabled={recState?.status === "pending" || recState?.status === "done"}
                    onClick={() => recover.mutate(stream)}
                    className="cursor-pointer rounded-sm bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-strong disabled:cursor-default disabled:bg-line disabled:text-text-muted"
                  >
                    {recState?.status === "pending"
                      ? "Recovering…"
                      : recState?.status === "done"
                        ? "Recovered"
                        : "Recover remainder"}
                  </button>
                  {recState?.status === "done" && recState.txHash && (
                    <a
                      href={explorerTxUrl(recState.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-accent-strong underline"
                    >
                      {recState.txHash.slice(0, 12)}…
                    </a>
                  )}
                  {recState?.status === "error" && <p className="text-sm text-danger">{recState.message}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
