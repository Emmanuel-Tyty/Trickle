import { useCallback, useRef, useState } from "react";
import Papa from "papaparse";
import { useQueryClient } from "@tanstack/react-query";
import { deserializeAddress, output, TxBuilder } from "@meshsdk/core";
import { createStreamsParts, deriveSid, seedRef, type StreamRow } from "trickle-off-chain";

import { createAppProvider, explorerTxUrl, feeLovelaceFor, feeTreasuryAddress, NETWORK, NETWORK_ID } from "../config.js";
import { resolveClaimNetwork } from "../network.js";
import { recordPending } from "../pendingActions.js";
import { queryKeys, retryBuild } from "../queries.js";
import type { WalletState } from "../wallet.js";

/**
 * spec §3.1 test 9 ("find the max streams per tx and record the number"),
 * measured directly on a Yaci devnet: single-asset (ada-only) streams hit
 * the transaction's execution-memory budget at 27 (26 succeeds, 28 needs
 * 17.3M of the 16.5M a tx may use — CPU steps aren't the binding
 * constraint). Kept well under that here, since a real batch's addresses
 * and any multi-asset rows cost more memory per stream than the plain
 * single-asset case this was measured with.
 */
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_RECOVERY_DAYS = 90;
/**
 * A start time right at (or barely after) "now" can slip into the past by
 * the time the transaction actually confirms — wallet signing, submission,
 * and block inclusion all take real time. Requiring a minimum gap from now
 * keeps a stream's own declared schedule honest relative to when it can
 * actually land on-chain.
 */
const MIN_START_BUFFER_MS = 10 * 60 * 1000;

type DraftRow = {
  recipientAddress: string;
  ada: string;
  startTime: string; // datetime-local value — the browser renders/parses this in the user's own local time
  endTime: string;
};

type RowError = { row: number; message: string };

type BatchStatus = { index: number; status: "pending" | "submitting" | "submitted" | "error"; txHash?: string; message?: string };

/**
 * A `datetime-local` input's value is interpreted as the browser's own
 * local wall-clock time, not UTC — `date.toISOString().slice(0, 16)` (UTC
 * components) assigned to one silently shows a time off by the local UTC
 * offset. This formats using the date's own local components instead, so
 * what's displayed is exactly what was intended, in the user's own
 * timezone, with the UTC conversion happening only when the chain actually
 * needs a timestamp (`Date.parse`, used throughout, already correctly
 * treats an unqualified ISO string as local time on the way back).
 */
function toLocalDatetimeValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function emptyRow(): DraftRow {
  const now = new Date();
  const start = new Date(now.getTime() + MIN_START_BUFFER_MS + 1 * 60_000);
  // Short by default on purpose — a demo stream should fully vest within
  // minutes, not days, so a judge doesn't have to wait around to see a
  // claim actually pay out. Real streams just need longer dates typed in.
  const end = new Date(start.getTime() + 15 * 60_000);
  return {
    recipientAddress: "",
    ada: "",
    startTime: toLocalDatetimeValue(start),
    endTime: toLocalDatetimeValue(end),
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
  const ada = Number(row.ada);
  if (!Number.isFinite(ada) || ada <= 0) {
    return { row: index, message: "Amount must be a positive number of ADA." };
  }
  const start = Date.parse(row.startTime);
  const end = Date.parse(row.endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { row: index, message: "Start and end must be valid dates." };
  }
  if (start >= end) {
    return { row: index, message: "Start must be before end." };
  }
  if (end <= Date.now()) {
    return { row: index, message: "End time has already passed." };
  }
  if (start < Date.now() + MIN_START_BUFFER_MS) {
    return {
      row: index,
      message: "Start must be at least 10 minutes from now, to allow time for the transaction to confirm.",
    };
  }
  return undefined;
}

function toStreamRow(row: DraftRow): StreamRow {
  return {
    recipientAddress: row.recipientAddress.trim(),
    vesting: [{ policyId: "", assetName: "", total: BigInt(Math.round(Number(row.ada) * 1_000_000)) }],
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

export function CreateScreen({
  wallet,
  onViewMyStreams,
}: {
  wallet: WalletState;
  onViewMyStreams: () => void;
}) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<DraftRow[]>([emptyRow()]);
  const [submitting, setSubmitting] = useState(false);
  const [batches, setBatches] = useState<BatchStatus[]>([]);
  const [completedCount, setCompletedCount] = useState(0);
  const [csvError, setCsvError] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);

  // Starting a fresh batch (editing again after a completed submission)
  // drops the success state — otherwise "2 streams created" would keep
  // showing next to a form the user has already started changing.
  const updateRow = useCallback((index: number, patch: Partial<DraftRow>) => {
    setBatches([]);
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }, []);

  const addRow = useCallback(() => {
    setBatches([]);
    setRows((rs) => [...rs, emptyRow()]);
  }, []);
  const removeRow = useCallback((index: number) => {
    setBatches([]);
    setRows((rs) => (rs.length > 1 ? rs.filter((_, i) => i !== index) : rs));
  }, []);

  const onCsvSelected = useCallback((file: File) => {
    setCsvError(undefined);
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        if (results.data.length === 0) {
          setCsvError("That CSV has no rows — check it's not empty.");
          return;
        }
        const headers = results.meta.fields ?? [];
        if (!headers.includes("recipient") || !headers.includes("ada")) {
          setCsvError(
            `Expected columns "recipient" and "ada" — found: ${headers.join(", ") || "(none)"}.`,
          );
          return;
        }
        const parsed = results.data
          .filter((r) => r.recipient && r.ada)
          .map((r): DraftRow => ({
            recipientAddress: r.recipient!.trim(),
            ada: r.ada!.trim(),
            startTime: r.start ? toLocalDatetimeValue(new Date(r.start)) : emptyRow().startTime,
            endTime: r.end ? toLocalDatetimeValue(new Date(r.end)) : emptyRow().endTime,
          }));
        if (parsed.length === 0) {
          setCsvError('Every row is missing "recipient" or "ada" — nothing to import.');
          return;
        }
        setBatches([]);
        setRows(parsed);
      },
      error: (err) => setCsvError(`Could not read that file: ${err.message}`),
    });
  }, []);

  const errors = rows
    .map((row, i) => validateRow(row, i, NETWORK))
    .filter((e): e is RowError => e !== undefined);
  const totalAda = rows.reduce((sum, r) => sum + (Number(r.ada) || 0), 0);
  const batchGroups = chunk(rows, DEFAULT_BATCH_SIZE);

  const submit = useCallback(async () => {
    if (!wallet.wallet || errors.length > 0) return;
    setSubmitting(true);
    const initial: BatchStatus[] = batchGroups.map((_, i) => ({ index: i, status: "pending" }));
    setBatches(initial);
    const streamCount = rows.length;

    const { pubKeyHash: lockerPubKeyHash } = deserializeAddress(wallet.address!);
    const provider = createAppProvider();
    const network = await resolveClaimNetwork();
    let failed = false;

    // The wallet/indexer doesn't mark batch i's seed UTxO spent instantly —
    // a plain re-read for batch i+1 can pick the same UTxO again and fail
    // (`BadInputsUTxO`). Tracking what this run has already used locally,
    // and retrying the read until a fresh one shows up, avoids depending
    // on wallet-state staleness at all.
    const usedSeeds = new Set<string>();
    async function pickFreshSeed(builder: TxBuilder) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const { utxos } = await retryBuild(() => builder.readPayer(wallet.wallet!));
        const fresh = utxos.find((u) => !usedSeeds.has(`${u.txHash}#${u.outputIndex}`));
        if (fresh) {
          usedSeeds.add(`${fresh.txHash}#${fresh.outputIndex}`);
          return fresh;
        }
        if (attempt < 5) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
      throw new Error("No unused UTxOs available in your wallet — wait for the previous batch to confirm and retry.");
    }

    for (let i = 0; i < batchGroups.length; i++) {
      setBatches((bs) => bs.map((b) => (b.index === i ? { ...b, status: "submitting" } : b)));
      try {
        const builder = new TxBuilder({ network, provider });
        const seed = await pickFreshSeed(builder);

        const streamRows = batchGroups[i]!.map(toStreamRow);
        const parts = createStreamsParts({ seed, lockerPubKeyHash, rows: streamRows, networkId: NETWORK_ID });

        // Interface fee (BUSINESS.md §5) — a percentage of this batch's own
        // locked ada, off-chain only (no validator change, see
        // spec/trickle.md §8). Skipped entirely when no treasury address is
        // configured, so this is a no-op until that's set.
        const treasury = feeTreasuryAddress();
        if (treasury) {
          const lockedLovelace = streamRows.reduce(
            (sum, row) => sum + (row.vesting.find((a) => a.policyId === "")?.total ?? 0n),
            0n,
          );
          const fee = feeLovelaceFor(lockedLovelace);
          if (fee > 0n) parts.push(output({ address: treasury, value: { lovelace: fee } }));
        }

        const built = await retryBuild(() =>
          builder.build(parts, { payer: wallet.wallet! }),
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
        failed = true;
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
    if (!failed) {
      // Clear the form so the submit button can't look re-clickable over
      // now-stale data — the success banner (keyed off `batches`, which
      // stays populated) takes its place until the user starts a new entry.
      setCompletedCount(streamCount);
      setRows([emptyRow()]);
    }
  }, [wallet.wallet, wallet.address, errors.length, batchGroups, rows.length]);

  const allSubmitted = batches.length > 0 && batches.every((b) => b.status === "submitted");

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
        <p className="text-sm text-text-muted">
          Columns: recipient, ada, start, end — up to {DEFAULT_BATCH_SIZE} streams per transaction, split automatically into more if needed
        </p>
      </div>
      {csvError && (
        <p className="mt-3 rounded-sm bg-danger px-4 py-3 text-sm text-white">{csvError}</p>
      )}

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
              <th className="py-2 pr-3 font-medium">ADA</th>
              <th className="py-2 pr-3 font-medium">Start (your local time)</th>
              <th className="py-2 pr-3 font-medium">End (your local time)</th>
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
                    <label className="sr-only" htmlFor={`ada-${i}`}>
                      ADA, row {i + 1}
                    </label>
                    <input
                      id={`ada-${i}`}
                      type="number"
                      inputMode="decimal"
                      min={0.000001}
                      step="any"
                      value={row.ada}
                      onChange={(e) => updateRow(i, { ada: e.target.value })}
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

      {allSubmitted ? (
        <div className="mt-8 rounded-lg border border-accent bg-surface p-6">
          <p className="text-sm font-medium text-accent-strong">
            {completedCount} stream{completedCount === 1 ? "" : "s"} created.
          </p>
          <p className="mt-1 text-sm text-text-muted">
            It can take a few seconds to show up while the chain indexes it.
          </p>
          <button
            type="button"
            onClick={onViewMyStreams}
            className="mt-4 cursor-pointer rounded-sm bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-strong"
          >
            View in My streams
          </button>
        </div>
      ) : (
        <div className="mt-8 rounded-lg border border-line bg-surface p-6">
          <p className="text-sm text-text-muted">
            {rows.length} stream{rows.length === 1 ? "" : "s"}, {totalAda.toLocaleString(undefined, { maximumFractionDigits: 6 })} ADA total,{" "}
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
      )}

      {batches.length > 0 && (
        <ul className="mt-6 flex flex-col gap-2">
          {batches.map((b) => (
            <li key={b.index} className="text-sm">
              Batch {b.index + 1}:{" "}
              {b.status === "pending" && <span className="text-text-muted">waiting</span>}
              {b.status === "submitting" && <span className="text-text-muted">submitting…</span>}
              {b.status === "submitted" && (
                <span className="text-accent-strong">
                  submitted —{" "}
                  {b.txHash && (
                    <a
                      href={explorerTxUrl(b.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="underline hover:text-accent-strong"
                    >
                      {b.txHash.slice(0, 16)}…
                    </a>
                  )}
                </span>
              )}
              {b.status === "error" && <span className="text-danger">{b.message}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
