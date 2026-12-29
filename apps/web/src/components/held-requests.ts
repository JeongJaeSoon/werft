import type { PendingRequest } from "@werft-ai/contracts";
import { useState } from "react";

type Asked = {
  readonly session_id: string;
  readonly request: PendingRequest;
};

const same = (one: Asked) => (other: Asked) =>
  other.request.request_id === one.request.request_id &&
  other.session_id === one.session_id;

/**
 * Requests in the order they were asked, those whose answer is on its way
 * among them. The cache drops a request as its answer goes; its row stays
 * until the answer settles, so nothing moves under the finger.
 */
export function useHeldRequests<T extends Asked>(listed: readonly T[]) {
  const [held, setHeld] = useState<readonly T[]>([]);
  const kept = held.filter((one) => !listed.some(same(one)));
  return {
    asked: [...listed, ...kept].sort(
      (a, b) =>
        Date.parse(a.request.created_at) - Date.parse(b.request.created_at),
    ),
    /** Whether it is there only because its answer is on its way. */
    isHeld: (one: Asked) => kept.some(same(one)),
    hold: (one: T) => setHeld((now) => [...now, one]),
    release: (one: Asked) =>
      setHeld((now) => now.filter((other) => !same(one)(other))),
  };
}
