/**
 * Centralized TanStack Query key factories + fetchers for every chain read
 * the app does. Each screen used to hand-roll this (useState/useEffect/
 * try-catch, one sequential for-loop per sid) — lifted out here so the
 * fetch logic is shared, cached, and parallelized instead of duplicated
 * three times with three different bugs.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { BrowserWallet, IFetcher, UTxO } from "@meshsdk/core";
import { authenticStreamUtxos, decodeVestingDatum, trickleScriptHash } from "trickle-off-chain";
import type { VestingDatum } from "@contracts-library/meshjs";

import type { AppProvider } from "./config.js";
import { CANONICAL_STALE_TIME, LIVE_REFETCH_INTERVAL, pendingBackoffMs } from "./queryClient.js";
import { throughBreaker } from "./koiosBreaker.js";

/**
 * Three real states, not two — "couldn't verify yet" (`pending`, genuinely
 * transient: indexing lag right after creation, or a Koios hiccup) and
 * "verified, but no UTxO left at the stream's address" (`spent`, meaning
 * fully claimed or recovered — permanent, can never become "ok" again)
 * used to both collapse into one `"unavailable"` status. That bug made a
 * freshly created, perfectly valid stream get stuck invisible forever
 * (one early lookup landed during indexing lag, got cached as
 * "unavailable" with infinite staleTime right alongside the genuinely-
 * permanent case) — confirmed directly. `"spent"` is also the
 * authoritative, chain-confirmed "this was claimed/recovered" record,
 * which is what should drive claimed-history display, not just the
 * local-only pending-actions log (see pendingActions.ts).
 */
export type CanonicalStream =
  | { status: "ok"; sid: string; datum: VestingDatum; vestingUtxo: UTxO }
  | { status: "spent"; sid: string }
  | { status: "pending"; sid: string };

/**
 * Every unit `fetchCollectionAssets(h)` returns already belongs to policy
 * `h` (that's what was queried) — but Mesh's `KoiosProvider` builds `unit`
 * as `asset.policy_id + asset.asset_name`, and Koios's `policy_asset_info`
 * doesn't repeat the policy id per row (redundant, since it's the query
 * param), so `unit` actually comes back as `"undefined" + sid`, not
 * `h + sid` (confirmed directly against the live response). Taking the
 * last 56 hex chars (a sid is always 28 bytes) sidesteps that bug — safe
 * here specifically because every entry is already policy-scoped by the
 * query itself, unlike a wallet's mixed-bag balance (see
 * `sidsFromWalletUnits` below).
 */
export function sidsFromCollectionUnits(units: string[]): string[] {
  return units.filter((u) => u.length >= 56).map((u) => u.slice(-56));
}

/**
 * A wallet's `getBalance()` can hold any token, not just Trickle receipts —
 * unlike the collection case above, a real prefix check is required here.
 * CIP-30 wallets return correctly-formed `policyId + assetName` units (the
 * Koios bug above is specific to `KoiosProvider.fetchCollectionAssets`),
 * so `startsWith(h)` is reliable for this source.
 */
export function sidsFromWalletUnits(units: string[]): string[] {
  const h = trickleScriptHash();
  return units
    .filter((u) => u.startsWith(h) && u.length === h.length + 56)
    .map((u) => u.slice(h.length));
}

export const queryKeys = {
  canonicalStream: (sid: string, networkId: 0 | 1) => ["canonicalStream", networkId, sid] as const,
  myStreamSids: (networkId: 0 | 1) => ["myStreamSids", networkId] as const,
  claimableReceiptUnits: (address: string, networkId: 0 | 1) => ["claimableReceiptUnits", networkId, address] as const,
};

/** Every sid ever minted under Trickle's policy (candidates for "my streams" — filtered by locker afterward). */
export const myStreamSidsQueryOptions = (provider: AppProvider, networkId: 0 | 1) => ({
  queryKey: queryKeys.myStreamSids(networkId),
  queryFn: () =>
    throughBreaker(async () => {
      const h = trickleScriptHash();
      const collection = await provider.fetchCollectionAssets(h);
      return sidsFromCollectionUnits(collection.assets.map((a) => a.unit));
    }),
  staleTime: LIVE_REFETCH_INTERVAL,
  refetchInterval: LIVE_REFETCH_INTERVAL,
});

/** Sids the connected wallet currently holds a receipt for (candidates for "claimable"). */
export const claimableReceiptUnitsQueryOptions = (
  getBalance: () => Promise<{ unit: string }[]>,
  address: string,
  networkId: 0 | 1,
) => ({
  queryKey: queryKeys.claimableReceiptUnits(address, networkId),
  queryFn: () =>
    throughBreaker(async () => {
      const balance = await getBalance();
      return sidsFromWalletUnits(balance.map((a) => a.unit));
    }),
  staleTime: LIVE_REFETCH_INTERVAL,
  refetchInterval: LIVE_REFETCH_INTERVAL,
});

/**
 * Mesh's CBOR/plutus-data handling (`@meshsdk/core-cst`, underpinned by
 * `@harmoniclabs/cbor`) isn't safe for two calls to be in flight at once in
 * the browser — confirmed directly: the same 9 real datums always decode
 * fine sequentially in Node, but `useQueries` running them in parallel in
 * the browser throws `CborContentException: Unexpected end of buffer`
 * partway through. It's not our own `decodeVestingDatum` call that's
 * unsafe — the provider's own `fetchAddressUTxOs` already parses each
 * UTxO's inline datum internally, so the hazard is inside Mesh's library
 * code, invoked by every concurrent fetch. (Consistent with the
 * module-init-ordering issue already known to affect this same library's
 * production build.) A tiny FIFO queue serializes the entire per-sid
 * fetch+parse pipeline — not just the decode line — keeping the caching
 * win (staleTime: Infinity means this cost is paid once per sid, ever)
 * while sacrificing true network-level parallelism for correctness.
 */
/**
 * Retries only the network-dependent build step (protocol params, UTxO
 * fetches) of a transaction, never the signing/submission that follows —
 * so a transient Koios hiccup (confirmed to happen under load today)
 * retries transparently instead of surfacing a raw error, without ever
 * risking a second wallet-signature prompt for one logical attempt.
 */
export async function retryBuild<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
    }
  }
  throw lastError;
}

let fetchQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const result = fetchQueue.then(fn);
  fetchQueue = result.catch(() => undefined);
  return result;
}

/** The single-sid building block every list query fans out into. */
export async function fetchCanonicalStream(
  fetcher: Pick<IFetcher, "fetchAddressUTxOs">,
  koiosBaseUrl: string,
  sid: string,
  networkId: 0 | 1,
): Promise<CanonicalStream> {
  return serialized(() =>
    throughBreaker(async () => {
      const result = await authenticStreamUtxos(fetcher, koiosBaseUrl, sid, networkId);
      if (result.status !== "ok") return { status: "pending", sid };
      if (result.utxos.length === 0) return { status: "spent", sid };
      const datum = decodeVestingDatum(result.canonicalDatumCbor);
      return { status: "ok", sid, datum, vestingUtxo: result.utxos[0]! };
    }),
  );
}

type QueryLike = { state: { data?: CanonicalStream; dataUpdateCount: number } };

export const canonicalStreamQueryOptions = (
  fetcher: Pick<IFetcher, "fetchAddressUTxOs">,
  koiosBaseUrl: string,
  sid: string,
  networkId: 0 | 1,
) => ({
  queryKey: queryKeys.canonicalStream(sid, networkId),
  queryFn: () => fetchCanonicalStream(fetcher, koiosBaseUrl, sid, networkId),
  // "ok" (live stream) and "spent" (fully claimed/recovered) are both
  // chain-confirmed and terminal-for-now — cache permanently, no polling.
  // Only "pending" (couldn't verify yet) keeps retrying, with capped
  // backoff instead of a flat interval forever (pendingBackoffMs stops
  // after a few attempts rather than polling indefinitely for something
  // that may never resolve).
  staleTime: (query: QueryLike) => (query.state.data?.status === "pending" ? LIVE_REFETCH_INTERVAL : CANONICAL_STALE_TIME),
  refetchInterval: (query: QueryLike) =>
    query.state.data?.status === "pending" ? pendingBackoffMs(query.state.dataUpdateCount) : false,
});

/**
 * Pull everything this wallet needs across every screen the moment it
 * connects — not lazily, only once the matching tab happens to mount —
 * so switching tabs after connecting shows data immediately instead of
 * kicking off a fresh fetch. Both list queries' own `refetchInterval`
 * keeps them live afterward; this just gets the first round going early,
 * including cache-warming every sid they turn up.
 */
export async function prefetchWalletData(
  queryClient: QueryClient,
  provider: AppProvider,
  wallet: BrowserWallet,
  address: string,
  koiosBaseUrl: string | undefined,
  networkId: 0 | 1,
): Promise<void> {
  if (!koiosBaseUrl) return;

  const [mySids, claimableSids] = await Promise.all([
    queryClient.fetchQuery(myStreamSidsQueryOptions(provider, networkId)),
    queryClient.fetchQuery(claimableReceiptUnitsQueryOptions(() => wallet.getBalance(), address, networkId)),
  ]);

  const allSids = [...new Set([...mySids, ...claimableSids])];
  await Promise.all(
    allSids.map((sid) =>
      queryClient.prefetchQuery(canonicalStreamQueryOptions(provider, koiosBaseUrl, sid, networkId)),
    ),
  );
}
