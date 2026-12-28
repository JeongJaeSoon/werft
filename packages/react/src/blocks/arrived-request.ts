import type { PendingRequest } from "@werft-ai/contracts";
import { useEffect, useRef, useState } from "react";

/**
 * The request that came last while the list was on the screen, for a screen
 * reader to say once. Those there from the start are read with the list, and
 * one whose answer was refused is not new.
 */
export function useArrived(
  items: readonly PendingRequest[],
): PendingRequest | undefined {
  const seen = useRef<Set<string> | null>(null);
  const [arrived, setArrived] = useState<PendingRequest | undefined>();
  useEffect(() => {
    const first = seen.current === null;
    seen.current ??= new Set();
    const known = seen.current;
    const fresh = items.filter((one) => !known.has(one.request_id));
    for (const one of fresh) known.add(one.request_id);
    const last = fresh.at(-1);
    if (!first && last !== undefined) setArrived(last);
  }, [items]);
  return arrived;
}
