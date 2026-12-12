import { QueryClient } from "@tanstack/react-query";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Most of what this app reads from chain is either immutable
      // (canonical datums — see CANONICAL_STALE_TIME below) or changes
      // slowly; a conservative default keeps occasional queries from
      // refetching on every focus/mount.
      staleTime: 30_000,
      // Koios's public tier intermittently 500s under load (confirmed
      // directly — hit repeatedly while testing this app) — a single
      // failure shouldn't drop a stream from view, so retry a few times
      // with backoff before giving up. The shared breaker (koiosBreaker.ts)
      // handles the "Koios is actually down" case across queries; this is
      // just per-query resilience to one-off blips.
      retry: 3,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
    },
  },
});

/** A verified ("ok") or terminal ("spent") canonical stream never changes again — cache forever. */
export const CANONICAL_STALE_TIME = Infinity;

/**
 * A "pending" canonical result (couldn't verify yet — e.g. indexing lag
 * right after creation) retries with capped backoff instead of a flat
 * interval forever: 5s, 10s, 20s, 40s, then it stops on its own rather
 * than polling indefinitely for something that may never resolve.
 */
const PENDING_BACKOFF_STEPS_MS = [5_000, 10_000, 20_000, 40_000];
export function pendingBackoffMs(failureCount: number): number | false {
  return PENDING_BACKOFF_STEPS_MS[failureCount] ?? false;
}

/** Collection/balance scans change as streams are created/claimed — poll for live updates.
 * Kept relatively infrequent (not tied to per-sid backoff) since it's a cheap, single call
 * and the pending-actions log already covers instant feedback for the acting user's own
 * just-submitted streams/claims. */
export const LIVE_REFETCH_INTERVAL = 30_000;

export const persister = createSyncStoragePersister({
  storage: window.localStorage,
  key: "trickle.queryCache",
});
