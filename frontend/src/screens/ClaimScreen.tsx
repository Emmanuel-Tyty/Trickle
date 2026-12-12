import { useCallback, useEffect, useState } from "react";
import type { UTxO } from "@meshsdk/core";
import { TxBuilder } from "@meshsdk/core";
import { slotStart, vestedQuantity, type VestingDatum } from "@contracts-library/meshjs";
import {
  authenticStreamUtxos,
  claimStreamParts,
  decodeVestingDatum,
  trickleScriptHash,
} from "trickle-off-chain";

import { createAppProvider, koiosBaseUrl, NETWORK, NETWORK_ID } from "../config.js";
import { resolveClaimNetwork } from "../network.js";
import type { WalletState } from "../wallet.js";

type ClaimableStream = {
  sid: string;
  datum: VestingDatum;
  vestingUtxo: UTxO;
  receiptUtxo: UTxO;
};

type RowStatus = "idle" | "claiming" | "claimed" | "error";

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
  const [streams, setStreams] = useState<ClaimableStream[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [rowStatus, setRowStatus] = useState<Record<string, { status: RowStatus; message?: string; txHash?: string }>>(
    {},
  );
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const load = useCallback(async () => {
    if (!wallet.wallet) return;
    setLoading(true);
    setLoadError(undefined);
    try {
      const provider = createAppProvider();
      const base = koiosBaseUrl();
      if (!base) throw new Error("Only Koios is supported for reading streams right now.");

      const balance = await wallet.wallet.getBalance();
      const h = trickleScriptHash();
      const sids = balance
        .map((a) => a.unit)
        .filter((unit) => unit.startsWith(h) && unit.length === h.length + 56)
        .map((unit) => unit.slice(h.length));

      const found: ClaimableStream[] = [];
      for (const sid of sids) {
        const result = await authenticStreamUtxos(provider, base, sid, NETWORK_ID);
        if (result.status !== "ok" || result.utxos.length === 0) continue;
        const datum = decodeVestingDatum(result.canonicalDatumCbor);
        const utxos = await wallet.wallet.getUtxos();
        const receiptUnit = h + sid;
        const receiptUtxo = utxos.find((u) =>
          u.output.amount.some((a) => a.unit === receiptUnit),
        );
        if (!receiptUtxo) continue;
        found.push({ sid, datum, vestingUtxo: result.utxos[0]!, receiptUtxo });
      }
      setStreams(found);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load your streams.");
    } finally {
      setLoading(false);
    }
  }, [wallet.wallet]);

  useEffect(() => {
    void load();
  }, [load]);

  const claim = useCallback(
    async (stream: ClaimableStream) => {
      if (!wallet.wallet) return;
      setRowStatus((s) => ({ ...s, [stream.sid]: { status: "claiming" } }));
      try {
        const provider = createAppProvider();
        const network = await resolveClaimNetwork();
        const builder = new TxBuilder({ network, provider });
        // A margin below the wall clock (spec §3.2) — submission latency and
        // minor clock drift can otherwise push the lower bound ahead of the
        // real chain tip by the time the tx lands.
        const validFrom = slotStart(builder, Date.now() - 60_000);
        const built = await builder.build(
          claimStreamParts({
            vestingUtxo: stream.vestingUtxo,
            datum: stream.datum,
            receiptUtxo: stream.receiptUtxo,
            validFrom,
          }),
          { payer: wallet.wallet },
        );
        const signed = await wallet.wallet.signTx(built.tx);
        const txHash = await wallet.wallet.submitTx(signed);
        setRowStatus((s) => ({ ...s, [stream.sid]: { status: "claimed", txHash } }));
      } catch (e) {
        setRowStatus((s) => ({
          ...s,
          [stream.sid]: {
            status: "error",
            message: e instanceof Error ? e.message : "Claim failed.",
          },
        }));
      }
    },
    [wallet.wallet],
  );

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
      <p className="mt-2 max-w-[60ch] text-text-muted">
        Receipts in your wallet, and what&rsquo;s vested so far.
      </p>

      {loading && <p className="mt-6 text-sm text-text-muted">Looking for receipts…</p>}
      {loadError && (
        <p className="mt-6 rounded-[var(--radius-sm)] bg-danger px-4 py-3 text-sm text-white">
          {loadError}
        </p>
      )}
      {!loading && !loadError && streams.length === 0 && (
        <p className="mt-6 text-sm text-text-muted">
          No Trickle receipts found in this wallet.
        </p>
      )}

      <ul className="mt-6 flex flex-col gap-4">
        {streams.map((stream) => {
          const vestedAda = vestedQuantity(
            stream.datum.vesting.find((a: { policyId: string; total: bigint }) => a.policyId === "")?.total ?? 0n,
            stream.datum.startTime,
            stream.datum.endTime,
            now,
          );
          const totalAda = stream.datum.vesting.find((a: { policyId: string; total: bigint }) => a.policyId === "")?.total ?? 0n;
          const status = rowStatus[stream.sid]?.status ?? "idle";
          const fullyVested = now >= stream.datum.endTime;

          return (
            <li
              key={stream.sid}
              className="rounded-[var(--radius-lg)] border border-line bg-surface p-6"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-mono text-sm text-text-muted">
                  {stream.sid.slice(0, 10)}…
                </p>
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
                  disabled={status === "claiming" || vestedAda === 0n}
                  onClick={() => void claim(stream)}
                  className="cursor-pointer rounded-[var(--radius-sm)] bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-strong disabled:cursor-default disabled:opacity-60"
                >
                  {status === "claiming" ? "Claiming…" : fullyVested ? "Claim all" : "Claim vested"}
                </button>
                {status === "claimed" && (
                  <p className="text-sm text-accent-strong">
                    Claimed — {rowStatus[stream.sid]?.txHash?.slice(0, 12)}…
                  </p>
                )}
                {status === "error" && (
                  <p className="text-sm text-danger">{rowStatus[stream.sid]?.message}</p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
