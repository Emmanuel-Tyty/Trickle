/**
 * Optimistic "what did I just do" log, keyed by the connected wallet's
 * pubkey hash. Written right after `signTx`+`submitTx` succeed — before the
 * indexer has any chance to know about it — so a just-created stream or a
 * just-submitted claim shows up immediately instead of waiting out a
 * from-scratch rescan. Entries are dropped once the real query result
 * confirms them, or after TIMEOUT_MS as a safety net against a missed
 * drop (e.g. the tx actually failed to land).
 */

export type PendingAction =
  | { kind: "create"; sid: string; txHash: string; submittedAt: number; lovelaceTotal: bigint; recipientAddress: string }
  | { kind: "claim"; sid: string; txHash: string; submittedAt: number }
  | { kind: "recover"; sid: string; txHash: string; submittedAt: number };

const TIMEOUT_MS = 10 * 60 * 1000;

function storageKey(pkh: string): string {
  return `trickle.pending.${pkh}`;
}

type StoredAction =
  | { kind: "create"; sid: string; txHash: string; submittedAt: number; lovelaceTotal: string; recipientAddress: string }
  | { kind: "claim"; sid: string; txHash: string; submittedAt: number }
  | { kind: "recover"; sid: string; txHash: string; submittedAt: number };

function readAll(pkh: string): PendingAction[] {
  try {
    const raw = localStorage.getItem(storageKey(pkh));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredAction[];
    return parsed.map((p): PendingAction =>
      p.kind === "create" ? { ...p, lovelaceTotal: BigInt(p.lovelaceTotal) } : p,
    );
  } catch {
    return [];
  }
}

function writeAll(pkh: string, actions: PendingAction[]): void {
  const serializable = actions.map((a) =>
    a.kind === "create" ? { ...a, lovelaceTotal: a.lovelaceTotal.toString() } : a,
  );
  localStorage.setItem(storageKey(pkh), JSON.stringify(serializable));
}

/**
 * Call right after a tx is submitted. A stream can be partially claimed more
 * than once (funds keep vesting after a claim, and the receipt stays in the
 * wallet) — so "claim" entries accumulate per txHash instead of overwriting
 * by sid, unlike "create"/"recover" which only ever happen once per sid.
 */
export function recordPending(pkh: string, action: PendingAction): void {
  const current =
    action.kind === "claim"
      ? readAll(pkh).filter((a) => !(a.kind === "claim" && a.sid === action.sid && a.txHash === action.txHash))
      : readAll(pkh).filter((a) => a.sid !== action.sid);
  writeAll(pkh, [...current, action]);
}

/** Call once a query result confirms a sid is now reflected on-chain. */
export function clearPending(pkh: string, sid: string): void {
  writeAll(pkh, readAll(pkh).filter((a) => a.sid !== sid));
}

/** Pending entries still worth showing — drops stale ones past the safety-net timeout. */
export function activePending(pkh: string): PendingAction[] {
  const now = Date.now();
  const live = readAll(pkh).filter((a) => now - a.submittedAt < TIMEOUT_MS);
  if (live.length !== readAll(pkh).length) writeAll(pkh, live);
  return live;
}
