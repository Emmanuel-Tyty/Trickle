import { useEffect, useState } from "react";
import { isCoolingDown, cooldownRemainingMs } from "./dataBreaker.js";

/**
 * Visible status for provider degradation — the direct fix for flakiness
 * that was only discoverable via devtools before: when the shared breaker
 * (dataBreaker.ts) is cooling down after repeated failures, every screen
 * reading chain data shows the same one clear message instead of silently
 * looking empty.
 */
export function DataStatusBanner() {
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  if (!isCoolingDown()) return null;

  return (
    <p className="mt-3 rounded-sm border border-danger bg-surface px-3 py-2 text-sm text-danger">
      The chain data provider is having trouble right now — retrying in {Math.ceil(cooldownRemainingMs() / 1000)}s.
    </p>
  );
}
