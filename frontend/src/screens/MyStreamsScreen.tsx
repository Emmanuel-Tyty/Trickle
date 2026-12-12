import { useCallback, useEffect, useState } from "react";
import type { UTxO } from "@meshsdk/core";
import { deserializeAddress, TxBuilder } from "@meshsdk/core";
import { slotStart, vestedQuantity, type VestingDatum } from "@contracts-library/meshjs";
import {
  authenticStreamUtxos,
  decodeVestingDatum,
  recoverStreamParts,
  trickleScriptHash,
} from "trickle-off-chain";

import { createAppProvider, koiosBaseUrl, NETWORK, NETWORK_ID } from "../config.js";
import { resolveClaimNetwork } from "../network.js";
import type { WalletState } from "../wallet.js";

type MyStream = {
  sid: string;
  datum: VestingDatum;
  lovelaceTotal: bigint;
  vestingUtxo: UTxO;
};

function formatAda(lovelace: bigint): string {
  return (Number(lovelace) / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function MyStreamsScreen({ wallet }: { wallet: WalletState }) {
  const [streams, setStreams] = useState<MyStream[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [recovering, setRecovering] = useState<Record<string, "pending" | "done" | string>>({});
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const load = useCallback(async () => {
    if (!wallet.wallet || !wallet.address) return;
    setLoading(true);
    setError(undefined);
    try {
      const provider = createAppProvider();
      const base = koiosBaseUrl();
      if (!base) throw new Error("Only Koios is supported for reading streams right now.");

      const { pubKeyHash: myPkh } = deserializeAddress(wallet.address);

      const h = trickleScriptHash();
      const collection = await provider.fetchCollectionAssets(h);
      const sids = collection.assets
        .map((a: { unit: string }) => a.unit)
        .filter((unit: string) => unit.startsWith(h) && unit.length === h.length + 56)
        .map((unit: string) => unit.slice(h.length));

      const mine: MyStream[] = [];
      for (const sid of sids) {
        const result = await authenticStreamUtxos(provider, base, sid, NETWORK_ID);
        if (result.status !== "ok" || result.utxos.length === 0) continue;
        const datum = decodeVestingDatum(result.canonicalDatumCbor);
        if (datum.locker.kind !== "key" || datum.locker.hash !== myPkh) continue;
        const lovelaceAsset = datum.vesting.find((a) => a.policyId === "");
        mine.push({
          sid,
          datum,
          lovelaceTotal: lovelaceAsset?.total ?? 0n,
          vestingUtxo: result.utxos[0]!,
        });
      }
      setStreams(mine);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your streams.");
    } finally {
      setLoading(false);
    }
  }, [wallet.wallet, wallet.address]);

  useEffect(() => {
    void load();
  }, [load]);

  const recover = useCallback(
    async (stream: MyStream) => {
      if (!wallet.wallet) return;
      setRecovering((s) => ({ ...s, [stream.sid]: "pending" }));
      try {
        const provider = createAppProvider();
        const network = await resolveClaimNetwork();
        const builder = new TxBuilder({ network, provider });
        const validFrom = slotStart(builder, Date.now() - 60_000);
        const built = await builder.build(
          recoverStreamParts({ vestingUtxo: stream.vestingUtxo, datum: stream.datum, validFrom }),
          { payer: wallet.wallet },
        );
        const signed = await wallet.wallet.signTx(built.tx);
        await wallet.wallet.submitTx(signed);
        setRecovering((s) => ({ ...s, [stream.sid]: "done" }));
      } catch (e) {
        setRecovering((s) => ({
          ...s,
          [stream.sid]: e instanceof Error ? e.message : "Recovery failed.",
        }));
      }
    },
    [wallet.wallet],
  );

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
      <p className="mt-2 max-w-[60ch] text-text-muted">
        Streams you created. Recover what&rsquo;s left once a stream&rsquo;s recovery time has passed.
      </p>

      {loading && <p className="mt-6 text-sm text-text-muted">Looking through every Trickle receipt…</p>}
      {error && (
        <p className="mt-6 rounded-sm bg-danger px-4 py-3 text-sm text-white">{error}</p>
      )}
      {!loading && !error && streams.length === 0 && (
        <p className="mt-6 text-sm text-text-muted">You haven&rsquo;t created any streams yet.</p>
      )}

      <ul className="mt-6 flex flex-col gap-4">
        {streams.map((stream) => {
          const vested = vestedQuantity(stream.lovelaceTotal, stream.datum.startTime, stream.datum.endTime, now);
          const recoverable = now > stream.datum.recoveryTime;
          const recState = recovering[stream.sid];

          return (
            <li
              key={stream.sid}
              className="rounded-lg border border-line bg-surface p-6"
            >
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
              {recoverable && (
                <div className="mt-4 flex items-center gap-3">
                  <button
                    type="button"
                    disabled={recState === "pending" || recState === "done"}
                    onClick={() => void recover(stream)}
                    className="cursor-pointer rounded-sm bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-strong disabled:cursor-default disabled:opacity-60"
                  >
                    {recState === "pending" ? "Recovering…" : recState === "done" ? "Recovered" : "Recover remainder"}
                  </button>
                  {recState && recState !== "pending" && recState !== "done" && (
                    <p className="text-sm text-danger">{recState}</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
