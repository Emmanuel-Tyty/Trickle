/**
 * A shared circuit breaker for the chain-data provider's calls. Without
 * this, when the provider starts erroring under load, every independent
 * query keeps retrying on its own schedule — which is the opposite of
 * backing off, since N queries each retrying doesn't reduce total request
 * volume, it multiplies it. This makes every provider-bound query share
 * one cooldown: once failures cross the threshold, everything
 * short-circuits with one clear error instead of each query hammering the
 * provider independently.
 */
const FAILURE_THRESHOLD = 3;
const FAILURE_WINDOW_MS = 15_000;
const COOLDOWN_MS = 20_000;

let failureTimestamps: number[] = [];
let cooldownUntil = 0;

export function recordFailure(): void {
  const now = Date.now();
  failureTimestamps = failureTimestamps.filter((t) => now - t < FAILURE_WINDOW_MS);
  failureTimestamps.push(now);
  if (failureTimestamps.length >= FAILURE_THRESHOLD) {
    cooldownUntil = now + COOLDOWN_MS;
    failureTimestamps = [];
  }
}

export function recordSuccess(): void {
  failureTimestamps = [];
}

export function isCoolingDown(): boolean {
  return Date.now() < cooldownUntil;
}

export function cooldownRemainingMs(): number {
  return Math.max(0, cooldownUntil - Date.now());
}

/** Wrap a provider-bound call: short-circuits during cooldown, records outcome otherwise. */
export async function throughBreaker<T>(fn: () => Promise<T>): Promise<T> {
  if (isCoolingDown()) {
    throw new Error(`The chain data provider is having trouble, retrying in ${Math.ceil(cooldownRemainingMs() / 1000)}s`);
  }
  try {
    const result = await fn();
    recordSuccess();
    return result;
  } catch (e) {
    recordFailure();
    throw e;
  }
}
