/**
 * Centralized TanStack Query key factories + fetchers for every chain read
 * the app does. Each screen used to hand-roll this (useState/useEffect/
 * try-catch, one sequential for-loop per sid) — lifted out here so the
 * fetch logic is shared, cached, and parallelized instead of duplicated
 * three times with three different bugs.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { BrowserWallet, UTxO } from "@meshsdk/core";
import { decodeVestingDatum, streamAddress, trickleScriptHash } from "trickle-off-chain";
import type { VestingDatum } from "@contracts-library/meshjs";

import { CANONICAL_STALE_TIME, LIVE_REFETCH_INTERVAL, pendingBackoffMs } from "./queryClient.js";
import { throughBreaker } from "./dataBreaker.js";

/**
 * Three real states, not two — "couldn't verify yet" (`pending`, genuinely
 * transient: indexing lag right after creation, or a provider hiccup) and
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
 * `h` (that's what was queried), so the last 56 hex chars (a sid is always
 * 28 bytes) reliably extracts the sid regardless of whether `unit` is
 * well-formed `policyId + assetName` — correct either way, since a policy
 * id is also always 56 hex chars.
 */
export function sidsFromCollectionUnits(units: string[]): string[] {
  return units.filter((u) => u.length >= 56).map((u) => u.slice(-56));
}

/**
 * A wallet's `getBalance()` can hold any token, not just Trickle receipts —
 * unlike the collection case above, a real prefix check is required here,
 * since other policies' units could coincidentally be the same length.
 */
export function sidsFromWalletUnits(units: string[]): string[] {
  const h = trickleScriptHash();
  return units
    .filter((u) => u.startsWith(h) && u.length === h.length + 56)
    .map((u) => u.slice(h.length));
}

export const queryKeys = {
  canonicalStreamsBulk: (sids: string[], networkId: 0 | 1) =>
    ["canonicalStreamsBulk", networkId, [...sids].sort().join(",")] as const,
  myStreamSids: (networkId: 0 | 1) => ["myStreamSids", networkId] as const,
  claimableReceiptUnits: (address: string, networkId: 0 | 1) => ["claimableReceiptUnits", networkId, address] as const,
  claimHistory: (sid: string, networkId: 0 | 1) => ["claimHistory", networkId, sid] as const,
};

export type BlockfrostRest = { baseUrl: string; headers: Record<string, string> };

async function blockfrostGet(rest: BlockfrostRest, path: string): Promise<unknown> {
  const res = await fetch(`${rest.baseUrl}${path}`, { headers: rest.headers });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Blockfrost ${path} returned HTTP ${res.status}`);
  return res.json();
}

/**
 * Every transaction that ever moved a given sid's receipt, oldest first,
 * with the mint (its first transaction) dropped — so this is purely the
 * "what happened to this receipt after it was created" list: transfers,
 * partial claims, and the final claim/recovery that spends the vesting
 * UTxO. The receipt-holder's localStorage pending log only remembers a
 * claim for 10 minutes (it's meant as instant feedback right after
 * submitting, not a permanent record) — this is the chain-sourced,
 * permanent equivalent, which is what "keep the full list of previous
 * claims on screen" needs.
 */
export async function fetchClaimHistory(
  rest: BlockfrostRest,
  sid: string,
  networkId: 0 | 1,
): Promise<{ txHash: string; blockTime: number }[]> {
  const h = trickleScriptHash();
  const rows = (await blockfrostGet(rest, `/assets/${h}${sid}/transactions`)) as
    | { tx_hash: string; block_time: number }[]
    | null;
  const candidates = [...(rows ?? [])].sort((a, b) => a.block_time - b.block_time).slice(1);
  if (candidates.length === 0) return [];

  // Every tx that ever moved the receipt includes plain wallet-to-wallet
  // transfers, not just claims/recovers — confirmed directly: a transfer
  // showed up right alongside a real claim in this list, both looking the
  // same from the asset's own history. A claim or recover is specifically
  // the one that spends the stream's own vesting UTxO, so only those
  // transactions actually count as "previous claims."
  const streamAddr = streamAddress(sid, networkId);
  const checked = await Promise.all(
    candidates.map(async (c) => {
      const tx = (await blockfrostGet(rest, `/txs/${c.tx_hash}/utxos`)) as { inputs: { address: string }[] } | null;
      return tx?.inputs.some((i) => i.address === streamAddr) ? c : null;
    }),
  );
  return checked
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .map((r) => ({ txHash: r.tx_hash, blockTime: r.block_time }));
}

export const claimHistoryQueryOptions = (rest: BlockfrostRest, sid: string, networkId: 0 | 1) => ({
  queryKey: queryKeys.claimHistory(sid, networkId),
  queryFn: () => throughBreaker(() => fetchClaimHistory(rest, sid, networkId)),
  staleTime: 15_000,
});

/**
 * Every sid ever minted under Trickle's policy (candidates for "my
 * streams" — filtered by locker afterward). Reads Blockfrost's
 * `/assets/policy/{h}` directly rather than through Mesh's
 * `fetchCollectionAssets` — confirmed directly that Mesh's wrapper (a) never
 * follows pagination past its first 100-asset page, so streams beyond the
 * 100th silently vanish from "My streams", and (b) swallows the underlying
 * HTTP error and returns an empty list on failure, which `throughBreaker`
 * then reads as a *success* (defeating the breaker) and the UI reads as
 * "you haven't created any streams yet" during a real outage. Reading the
 * endpoint raw fixes both: real pagination, and a real thrown error.
 */
export const myStreamSidsQueryOptions = (rest: BlockfrostRest, networkId: 0 | 1) => ({
  queryKey: queryKeys.myStreamSids(networkId),
  queryFn: () =>
    throughBreaker(async () => {
      const h = trickleScriptHash();
      const units: string[] = [];
      for (let page = 1; ; page++) {
        const res = await fetch(`${rest.baseUrl}/assets/policy/${h}?page=${page}`, { headers: rest.headers });
        if (res.status === 404) break; // no assets under this policy yet
        if (!res.ok) throw new Error(`Blockfrost /assets/policy/${h} returned HTTP ${res.status}`);
        const rows = (await res.json()) as { asset: string }[];
        if (rows.length === 0) break;
        units.push(...rows.map((r) => r.asset));
        if (rows.length < 100) break; // last page
      }
      return sidsFromCollectionUnits(units);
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
 * fine sequentially in Node, but running them in parallel in the browser
 * throws `CborContentException: Unexpected end of buffer` partway through.
 * Pure parsing, microseconds each — a tiny FIFO queue serializes just the
 * decode calls, which costs nothing next to the network round-trips.
 */
let fetchQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => T | Promise<T>): Promise<T> {
  const result = fetchQueue.then(fn);
  fetchQueue = result.catch(() => undefined);
  return result;
}

/**
 * Builds the canonical status for every sid in one pass, using Blockfrost's
 * REST shapes directly (no bulk-array endpoint, but each call is
 * independent so they all run in parallel — not the N serialized
 * round-trips a naive sequential per-sid loop would cost):
 *
 * 1. `/assets/{asset}` — gives `initial_mint_tx_hash` directly per sid, no
 *    "most recent vs first" ambiguity.
 * 2. `/txs/{hash}/utxos` — once per *unique* mint tx (several sids can
 *    share a batch-minted tx) — gives each output's `address` and
 *    `inline_datum` embedded directly, no separate datum-hash round trip.
 * 3. `/addresses/{address}/utxos` — the stream address's current UTxOs,
 *    `inline_datum` embedded directly per UTxO.
 *
 * A sid is `"ok"` if its canonical (mint-tx) datum bytes still match a
 * live UTxO at its address; `"spent"` if the canonical datum resolved but
 * no matching UTxO remains (fully claimed/recovered); `"pending"` if the
 * mint tx or its datum couldn't be resolved yet (indexing lag).
 */
export async function fetchCanonicalStreamsBulk(
  rest: BlockfrostRest,
  sids: string[],
  networkId: 0 | 1,
): Promise<CanonicalStream[]> {
  if (sids.length === 0) return [];
  const h = trickleScriptHash();
  const addresses = sids.map((sid) => streamAddress(sid, networkId));

  const assetInfos = await Promise.all(
    sids.map((sid) =>
      throughBreaker(() => blockfrostGet(rest, `/assets/${h}${sid}`)) as Promise<
        { initial_mint_tx_hash?: string } | null
      >,
    ),
  );

  const mintTxHashes = [...new Set(assetInfos.map((a) => a?.initial_mint_tx_hash).filter((v): v is string => !!v))];
  const mintTxUtxosEntries = await Promise.all(
    mintTxHashes.map(async (tx) => {
      const data = (await throughBreaker(() => blockfrostGet(rest, `/txs/${tx}/utxos`))) as {
        outputs: { address: string; inline_datum?: string | null }[];
      } | null;
      return [tx, data] as const;
    }),
  );
  const mintTxUtxosByHash = new Map(mintTxUtxosEntries);

  const canonicalBySid = new Map<string, string>();
  for (let i = 0; i < sids.length; i++) {
    const mintTx = assetInfos[i]?.initial_mint_tx_hash;
    const utxos = mintTx ? mintTxUtxosByHash.get(mintTx) : undefined;
    const match = utxos?.outputs.find((o) => o.address === addresses[i]);
    if (match?.inline_datum) canonicalBySid.set(sids[i]!, match.inline_datum);
  }

  const addressUtxos = await Promise.all(
    addresses.map((addr) =>
      throughBreaker(() => blockfrostGet(rest, `/addresses/${addr}/utxos`)) as Promise<
        { tx_hash: string; output_index: number; amount: { unit: string; quantity: string }[]; inline_datum?: string | null }[] | null
      >,
    ),
  );

  return Promise.all(
    sids.map(async (sid, i) => {
      const canonicalDatumCbor = canonicalBySid.get(sid);
      if (!canonicalDatumCbor) return { status: "pending", sid } as const;

      const utxos = addressUtxos[i] ?? [];
      const authentic = utxos.find((u) => u.inline_datum === canonicalDatumCbor);
      if (!authentic) return { status: "spent", sid } as const;

      const datum = await serialized(() => decodeVestingDatum(canonicalDatumCbor));
      const vestingUtxo: UTxO = {
        input: { txHash: authentic.tx_hash, outputIndex: authentic.output_index },
        output: {
          address: addresses[i]!,
          amount: authentic.amount,
          plutusData: canonicalDatumCbor,
        },
      };
      return { status: "ok", sid, datum, vestingUtxo } as const;
    }),
  );
}

type BulkQueryLike = { state: { data?: CanonicalStream[]; dataUpdateCount: number } };

/**
 * The screens' main entry point — one query for the whole sid list instead
 * of one `useQuery` per sid. Re-fetches (and its own backoff) apply to the
 * whole batch if *any* sid in it is still "pending"; once every sid in a
 * given list is settled (`ok`/`spent`) it stops polling.
 */
export const canonicalStreamsBulkQueryOptions = (
  rest: BlockfrostRest,
  sids: string[],
  networkId: 0 | 1,
) => ({
  queryKey: queryKeys.canonicalStreamsBulk(sids, networkId),
  queryFn: () => fetchCanonicalStreamsBulk(rest, sids, networkId),
  staleTime: (query: BulkQueryLike) =>
    query.state.data?.some((d) => d.status === "pending") ? LIVE_REFETCH_INTERVAL : CANONICAL_STALE_TIME,
  refetchInterval: (query: BulkQueryLike) =>
    query.state.data?.some((d) => d.status === "pending") ? pendingBackoffMs(query.state.dataUpdateCount) : false,
});

/** A stable key for a sid's current on-chain position, or its status if it has none — used by `waitForSidConfirmed` to detect a real change. */
export function sidPositionKey(result: CanonicalStream | undefined): string {
  if (!result) return "missing";
  if (result.status !== "ok") return result.status;
  return `${result.vestingUtxo.input.txHash}#${result.vestingUtxo.input.outputIndex}`;
}

/**
 * Right after a claim or recover succeeds, a plain `invalidateQueries` +
 * refetch races the provider's own indexing lag — confirmed directly: the
 * refetch right after submitting often still sees the *old*, now-spent
 * UTxO, and because a settled "ok" result caches forever
 * (`CANONICAL_STALE_TIME`), that stale reference gets locked in until
 * something else bumps it. The next claim/recover attempt on the same sid
 * then tries to spend an input the chain already consumed
 * ("unknown UTxO references"). Polling with backoff until the sid's
 * position actually changes — instead of trusting one refetch right after
 * submission — closes that race.
 */
export async function waitForSidConfirmed(
  queryClient: QueryClient,
  rest: BlockfrostRest,
  sids: string[],
  networkId: 0 | 1,
  sid: string,
  previousKey: string,
): Promise<void> {
  const steps = [3_000, 5_000, 8_000, 15_000, 30_000, 30_000];
  for (const delay of steps) {
    const result = await queryClient.fetchQuery({
      queryKey: queryKeys.canonicalStreamsBulk(sids, networkId),
      queryFn: () => fetchCanonicalStreamsBulk(rest, sids, networkId),
      staleTime: 0,
    });
    if (sidPositionKey(result.find((r) => r.sid === sid)) !== previousKey) return;
    await new Promise((r) => setTimeout(r, delay));
  }
}

/**
 * Retries only the network-dependent build step (protocol params, UTxO
 * fetches) of a transaction, never the signing/submission that follows —
 * so a transient provider hiccup retries transparently instead of
 * surfacing a raw error, without ever risking a second wallet-signature
 * prompt for one logical attempt.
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
  wallet: BrowserWallet,
  address: string,
  rest: BlockfrostRest,
  networkId: 0 | 1,
): Promise<void> {
  const [mySids, claimableSids] = await Promise.all([
    queryClient.fetchQuery(myStreamSidsQueryOptions(rest, networkId)),
    queryClient.fetchQuery(claimableReceiptUnitsQueryOptions(() => wallet.getBalance(), address, networkId)),
  ]);

  const allSids = [...new Set([...mySids, ...claimableSids])];
  await queryClient.prefetchQuery(canonicalStreamsBulkQueryOptions(rest, allSids, networkId));
}
