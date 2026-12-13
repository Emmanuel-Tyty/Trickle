import { useCallback, useRef, useState } from "react";
import Papa from "papaparse";
import { useQueryClient } from "@tanstack/react-query";
import { deserializeAddress, TxBuilder } from "@meshsdk/core";
import { createStreamsParts, deriveSid, seedRef, type StreamRow } from "trickle-off-chain";

import { createAppProvider, NETWORK, NETWORK_ID } from "../config.js";
import { resolveClaimNetwork } from "../network.js";
import { recordPending } from "../pendingActions.js";
import { queryKeys, retryBuild } from "../queries.js";
import type { WalletState } from "../wallet.js";

/**
 * The real limit per batch isn't measured yet (spec §3.1 test 9 — "find the
 * max streams per tx and record the number"). This conservative default
 * keeps a single tx comfortably under size/execution-unit limits until
 * that measurement exists; stated here rather than silently guessed.
 */
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_RECOVERY_DAYS = 90;

type DraftRow = {
  recipientAddress: string;
  lovelace: string;
  startTime: string; // datetime-local value
  endTime: string;
};

type RowError = { row: number; message: string };

type BatchStatus = { index: number; status: "pending" | "submitting" | "submitted" | "error"; txHash?: string; message?: string };

function emptyRow(): DraftRow {
  const now = new Date();
  const start = new Date(now.getTime() + 2 * 60_000);
  const end = new Date(now.getTime() + 30 * 24 * 60 * 60_000);
  return {
    recipientAddress: "",
    lovelace: "",
    startTime: start.toISOString().slice(0, 16),
    endTime: end.toISOString().slice(0, 16),
  };
}

function networkPrefix(network: string): string {
  return network === "mainnet" ? "addr1" : "addr_test1";
}

function validateRow(row: DraftRow, index: number, network: string): RowError | undefined {
  if (!row.recipientAddress.trim()) {
    return { row: index, message: "Recipient address is required." };
  }
  if (!row.recipientAddress.startsWith(networkPrefix(network))) {
    return { row: index, message: `Address doesn't look like a ${network} address.` };
  }
  try {
    deserializeAddress(row.recipientAddress);
  } catch {
    return { row: index, message: "Not a valid Cardano address." };
  }
  const lovelace = Number(row.lovelace);
  if (!Number.isFinite(lovelace) || lovelace <= 0) {
    return { row: index, message: "Amount must be a positive number of lovelace." };
  }
  const start = Date.parse(row.startTime);
  const end = Date.parse(row.endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { row: index, message: "Start and end must be valid dates." };
  }
  if (start >= end) {
    return { row: index, message: "Start must be before end." };
  }
  return undefined;
}

function toStreamRow(row: DraftRow): StreamRow {
  return {
    recipientAddress: row.recipientAddress.trim(),
    vesting: [{ policyId: "", assetName: "", total: BigInt(Math.round(Number(row.lovelace))) }],
    startTime: Date.parse(row.startTime),
    endTime: Date.parse(row.endTime),
    recoveryTime: Date.parse(row.endTime) + DEFAULT_RECOVERY_DAYS * 24 * 60 * 60_000,
  };
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function CreateScreen({ wallet }: { wallet: WalletState }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<DraftRow[]>([emptyRow()]);
  const [submitting, setSubmitting] = useState(false);
  const [batches, setBatches] = useState<BatchStatus[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const updateRow = useCallback((index: number, patch: Partial<DraftRow>) => {
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }, []);

  const addRow = useCallback(() => setRows((rs) => [...rs, emptyRow()]), []);
  const removeRow = useCallback(
    (index: number) => setRows((rs) => (rs.length > 1 ? rs.filter((_, i) => i !== index) : rs)),
    [],
  );

  const onCsvSelected = useCallback((file: File) => {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const parsed = results.data
          .filter((r) => r.recipient && r.lovelace)
          .map((r): DraftRow => ({
            recipientAddress: r.recipient!.trim(),
            lovelace: r.lovelace!.trim(),
            startTime: r.start ? new Date(r.start).toISOString().slice(0, 16) : emptyRow().startTime,
            endTime: r.end ? new Date(r.end).toISOString().slice(0, 16) : emptyRow().endTime,
          }));
        if (parsed.length > 0) setRows(parsed);
      },
    });
  }, []);

  const errors = rows
    .map((row, i) => validateRow(row, i, NETWORK))
    .filter((e): e is RowError => e !== undefined);
  const totalLovelace = rows.reduce((sum, r) => sum + (Number(r.lovelace) || 0), 0);
  const batchGroups = chunk(rows, DEFAULT_BATCH_SIZE);

  const submit = useCallback(async () => {
    if (!wallet.wallet || errors.length > 0) return;
    setSubmitting(true);
    const initial: BatchStatus[] = batchGroups.map((_, i) => ({ index: i, status: "pending" }));
    setBatches(initial);

    const { pubKeyHash: lockerPubKeyHash } = deserializeAddress(wallet.address!);
    const provider = createAppProvider();
    const network = await resolveClaimNetwork();

    for (let i = 0; i < batchGroups.length; i++) {
      setBatches((bs) => bs.map((b) => (b.index === i ? { ...b, status: "submitting" } : b)));
      try {
        const builder = new TxBuilder({ network, provider });
        const { utxos } = await retryBuild(() => builder.readPayer(wallet.wallet!));
        const seed = utxos[0];
        if (!seed) throw new Error("No UTxOs available in your wallet.");

        const streamRows = batchGroups[i]!.map(toStreamRow);
        const built = await retryBuild(() =>
          builder.build(
            createStreamsParts({ seed, lockerPubKeyHash, rows: streamRows }),
            { payer: wallet.wallet! },
          ),
        );
        const signed = await wallet.wallet.signTx(built.tx);
        const txHash = await wallet.wallet.submitTx(signed);
        setBatches((bs) => bs.map((b) => (b.index === i ? { ...b, status: "submitted", txHash } : b)));

        // Record each of this batch's streams as "pending" immediately —
        // the whole point is not waiting on the indexer to find out a
        // stream you just created actually exists (My Streams merges this
        // in instantly instead of a slow from-scratch rescan).
        const ref = seedRef(seed);
        streamRows.forEach((row, rowIndex) => {
          const sid = deriveSid(ref, rowIndex);
          const lovelaceTotal = row.vesting.find((a) => a.policyId === "")?.total ?? 0n;
          recordPending(lockerPubKeyHash, {
            kind: "create",
            sid,
            txHash,
            submittedAt: Date.now(),
            lovelaceTotal,
            recipientAddress: row.recipientAddress,
          });
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.myStreamSids(NETWORK_ID) });
      } catch (e) {
        setBatches((bs) =>
          bs.map((b) =>
            b.index === i
              ? { ...b, status: "error", message: e instanceof Error ? e.message : "Batch failed." }
              : b,
          ),
        );
        break; // don't submit later batches after a failure — rows already submitted are live.
      }
    }
    setSubmitting(false);
  }, [wallet.wallet, wallet.address, errors.length, batchGroups]);

  if (!wallet.address) {
    return (
      <section aria-labelledby="create-heading">
        <h2 id="create-heading" className="font-display text-2xl font-medium">
          Create
        </h2>
        <p className="mt-3 max-w-[60ch] text-text-muted">Connect a wallet to create streams.</p>
      </section>
    );
  }

  if (wallet.networkOk === false) {
    return (
      <section aria-labelledby="create-heading">
        <h2 id="create-heading" className="font-display text-2xl font-medium">
          Create
        </h2>
        <p className="mt-3 max-w-[60ch] text-danger">
          Your wallet is on the wrong network. Switch to {NETWORK} and reconnect.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="create-heading">
      <h2 id="create-heading" className="font-display text-2xl font-medium">
        Create
      </h2>
      <p className="mt-2 max-w-[60ch] text-text-muted">
        One row per stream: who receives it, how much, and when it vests.
      </p>

      <div className="mt-6 flex items-center gap-3">
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          className="cursor-pointer rounded-sm border border-line px-4 py-2 text-sm font-medium transition-colors duration-150 hover:bg-bg"
        >
          Upload CSV
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onCsvSelected(file);
            e.target.value = "";
          }}
        />
        <p className="text-sm text-text-muted">Columns: recipient, lovelace, start, end</p>
      </div>

      <div className="mt-6 overflow-x-auto">
        <table className="w-full min-w-205 table-fixed border-collapse text-sm">
          <colgroup>
            <col className="w-[38%]" />
            <col className="w-40" />
            <col className="w-47.5" />
            <col className="w-47.5" />
            <col className="w-11" />
          </colgroup>
          <thead>
            <tr className="border-b border-line text-left text-text-muted">
              <th className="py-2 pr-3 font-medium">Recipient</th>
              <th className="py-2 pr-3 font-medium">Lovelace</th>
              <th className="py-2 pr-3 font-medium">Start</th>
              <th className="py-2 pr-3 font-medium">End</th>
              <th className="py-2 font-medium">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const rowError = errors.find((e) => e.row === i);
              return (
                <tr key={i} className="border-b border-line">
                  <td className="py-2 pr-3">
                    <label className="sr-only" htmlFor={`recipient-${i}`}>
                      Recipient address, row {i + 1}
                    </label>
                    <input
                      id={`recipient-${i}`}
                      type="text"
                      inputMode="text"
                      autoComplete="off"
                      value={row.recipientAddress}
                      onChange={(e) => updateRow(i, { recipientAddress: e.target.value })}
                      placeholder={`${networkPrefix(NETWORK)}…`}
                      className={`w-full rounded-sm border bg-surface px-2 py-1.5 font-mono text-xs focus-visible:outline-2 focus-visible:outline-accent ${rowError ? "border-danger" : "border-line"}`}
                    />
                  </td>
                  <td className="py-2 pr-3">
                    <label className="sr-only" htmlFor={`lovelace-${i}`}>
                      Lovelace, row {i + 1}
                    </label>
                    <input
                      id={`lovelace-${i}`}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      value={row.lovelace}
                      onChange={(e) => updateRow(i, { lovelace: e.target.value })}
                      className={`w-full rounded-sm border bg-surface px-2 py-1.5 font-mono text-xs tabular-nums focus-visible:outline-2 focus-visible:outline-accent ${rowError ? "border-danger" : "border-line"}`}
                    />
                  </td>
                  <td className="py-2 pr-3">
                    <label className="sr-only" htmlFor={`start-${i}`}>
                      Start time, row {i + 1}
                    </label>
                    <input
                      id={`start-${i}`}
                      type="datetime-local"
                      value={row.startTime}
                      onChange={(e) => updateRow(i, { startTime: e.target.value })}
                      className={`w-full rounded-sm border bg-surface px-2 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-accent ${rowError ? "border-danger" : "border-line"}`}
                    />
                  </td>
                  <td className="py-2 pr-3">
                    <label className="sr-only" htmlFor={`end-${i}`}>
                      End time, row {i + 1}
                    </label>
                    <input
                      id={`end-${i}`}
                      type="datetime-local"
                      value={row.endTime}
                      onChange={(e) => updateRow(i, { endTime: e.target.value })}
                      className={`w-full rounded-sm border bg-surface px-2 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-accent ${rowError ? "border-danger" : "border-line"}`}
                    />
                  </td>
                  <td className="py-2">
                    <button
                      type="button"
                      onClick={() => removeRow(i)}
                      aria-label={`Remove row ${i + 1}`}
                      disabled={rows.length === 1}
                      className="h-11 w-11 cursor-pointer rounded-sm text-text-muted transition-colors duration-150 hover:bg-bg hover:text-danger disabled:cursor-default disabled:opacity-40"
                    >
                      ✕
                    </button>
                  </td>
                  {rowError && (
                    <td colSpan={5} className="pb-2 text-xs text-danger">
                      {rowError.message}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <button
        type="button"
        onClick={addRow}
        className="mt-3 cursor-pointer rounded-sm border border-line px-3 py-1.5 text-sm font-medium transition-colors duration-150 hover:bg-bg"
      >
        Add row
      </button>

      <div className="mt-8 rounded-lg border border-line bg-surface p-6">
        <p className="text-sm text-text-muted">
          {rows.length} stream{rows.length === 1 ? "" : "s"}, {formatAda(totalLovelace)} ADA total,{" "}
          {batchGroups.length} transaction{batchGroups.length === 1 ? "" : "s"}
          {batchGroups.length > 1 && ` (max ${DEFAULT_BATCH_SIZE} streams per transaction)`}
        </p>
        <button
          type="button"
          disabled={submitting || errors.length > 0}
          onClick={() => void submit()}
          className="mt-4 cursor-pointer rounded-sm bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-strong disabled:cursor-default disabled:bg-line disabled:text-text-muted"
        >
          {submitting ? "Creating…" : "Create streams"}
        </button>
      </div>

      {batches.length > 0 && (
        <ul className="mt-6 flex flex-col gap-2">
          {batches.map((b) => (
            <li key={b.index} className="text-sm">
              Batch {b.index + 1}:{" "}
              {b.status === "pending" && <span className="text-text-muted">waiting</span>}
              {b.status === "submitting" && <span className="text-text-muted">submitting…</span>}
              {b.status === "submitted" && (
                <span className="text-accent-strong">submitted — {b.txHash?.slice(0, 16)}…</span>
              )}
              {b.status === "error" && <span className="text-danger">{b.message}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function formatAda(lovelace: number): string {
  return (lovelace / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 });
}
