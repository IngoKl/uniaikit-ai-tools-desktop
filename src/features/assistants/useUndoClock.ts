import { useEffect, useState } from "react";

/** setTimeout holds a signed 32-bit delay. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The current time, refreshed once when `undoUntil` passes, so
 * „Rückgängig machen“ disappears on time without a ticking clock.
 */
export function useUndoClock(undoUntil: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (undoUntil === null) return;
    const deadline = Date.parse(undoUntil);
    if (Number.isNaN(deadline)) return;
    const wait = deadline - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(wait + 50, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [undoUntil]);
  return now;
}
