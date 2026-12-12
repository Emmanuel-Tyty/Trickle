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
      retry: 1,
    },
  },
});

/** Canonical datum/stream lookups never change once found (spec/trickle.md §2.5) — cache forever. */
export const CANONICAL_STALE_TIME = Infinity;

/** Collection/balance scans change as streams are created/claimed — poll for live updates. */
export const LIVE_REFETCH_INTERVAL = 15_000;

export const persister = createSyncStoragePersister({
  storage: window.localStorage,
  key: "trickle.queryCache",
});
