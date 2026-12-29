import type { PendingRequest } from "@werft-ai/contracts";
import { useEffect, useState } from "react";

const TIMER_MAX = 2 ** 31 - 1;

/** Date.now(), read again when the soonest of these requests lapses. */
export function useLapseClock(
  requests: readonly PendingRequest[] | undefined,
): number {
  const [now, setNow] = useState(Date.now);
  const next = Math.min(
    ...(requests ?? [])
      .map((request) => Date.parse(request.expires_at))
      .filter((at) => at > now),
  );
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(0, next - Date.now()), TIMER_MAX),
    );
    return () => clearTimeout(id);
  }, [next]);
  return now;
}
