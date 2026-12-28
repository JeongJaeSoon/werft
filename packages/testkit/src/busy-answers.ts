import type { RecordedRequest } from "./fakes/anthropic.ts";
import { specIdOf } from "./fakes/scripted-messages.ts";

/** A provider's answer that turns a call away, as busy or as a failure. */
export type BusyAnswer = "429" | "503-overloaded" | "529" | "529-hours" | "503";

/**
 * The answers an engine call is turned away with, in order, when its
 * GATE-SPEC id starts with the run's name; the calls after them are answered
 * as usual. `busy-mix`: three busy answers, then a 503 that is a failure.
 * `busy-bare`: as many failures as an engine tries a call. `busy-end`: a wait
 * longer than the egress proxy holds a call, so the engine is told; where the
 * installation's provider retries are 0 the turn fails on it.
 */
export const BUSY_RUNS: Readonly<Record<string, readonly BusyAnswer[]>> = {
  "busy-mix": ["429", "503-overloaded", "529", "503"],
  "busy-bare": ["503", "503", "503"],
  "busy-end": ["529-hours"],
};

const ANSWERS: Readonly<
  Record<
    BusyAnswer,
    { status: number; type: string; message: string; retryAfter?: string }
  >
> = {
  // No retry-after: a provider that names no wait.
  "429": { status: 429, type: "rate_limit_error", message: "Rate limited" },
  "503-overloaded": { status: 503, type: "overloaded_error", message: "Busy" },
  "529": { status: 529, type: "overloaded_error", message: "Overloaded" },
  "529-hours": {
    status: 529,
    type: "overloaded_error",
    message: "Overloaded",
    retryAfter: "7200",
  },
  "503": { status: 503, type: "api_error", message: "Unavailable" },
};

export type BusyTurn = { spec: string; call: number; status: number };

/**
 * The fake's `admit`: each engine call (one offering tools) of a busy run's
 * spec is told its turn in `told`, and turned away while the run has answers
 * left. Side calls (titles, summaries) offer no tools and always go.
 */
export function busyAdmit(told: (turn: BusyTurn) => void) {
  const calls = new Map<string, number>();
  return (request: RecordedRequest): Response | undefined => {
    if ((request.body.tools ?? []).length === 0) return undefined;
    const spec = specIdOf(request);
    if (spec === null) return undefined;
    const run = Object.entries(BUSY_RUNS).find(([name]) =>
      spec.startsWith(name),
    )?.[1];
    if (run === undefined) return undefined;
    const call = calls.get(spec) ?? 0;
    calls.set(spec, call + 1);
    const answer = run[call];
    if (answer === undefined) {
      told({ spec, call, status: 200 });
      return undefined;
    }
    const { status, type, message, retryAfter } = ANSWERS[answer];
    told({ spec, call, status });
    return Response.json(
      { type: "error", error: { type, message } },
      {
        status,
        ...(retryAfter && { headers: { "retry-after": retryAfter } }),
      },
    );
  };
}
