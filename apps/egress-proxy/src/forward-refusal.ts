import type { Asked } from "./environment-witness.ts";
import type { EgressProxyOptions } from "./proxy-options.ts";
import type { ClientState } from "./proxy-state.ts";
import { reportable } from "./proxy-words.ts";
import type { ProxyRequest } from "./request.ts";

type Noting = Pick<EgressProxyOptions, "refusals">;

const NOT_NOTED: Asked = { passed() {}, refused() {} };

/** A request of the forward port's begins with its first byte. */
export function noteAsked({ refusals }: Noting, state: ClientState): void {
  state.asked ??= refusals?.asked(state.remote) ?? null;
}

/**
 * The control API's own calls are the worker's, not its commands', and a
 * health check or a bind asks for nothing.
 */
export function noteRead(
  state: ClientState,
  { kind }: ProxyRequest,
  control: boolean,
): void {
  if (!control && kind !== "health" && kind !== "bind") return;
  state.asked?.passed();
  state.asked = NOT_NOTED;
}

/** What the forward port answers in place of what was asked for. */
export function noteForwardRefusal(
  options: Noting,
  state: ClientState,
  status: number,
  host?: string,
): void {
  // One turned away before it said anything was asking too.
  noteAsked(options, state);
  state.asked?.refused(
    status !== 403
      ? { kind: "unanswered" }
      : host !== undefined && reportable(host)
        ? { kind: "address", host }
        : { kind: "other" },
  );
}

/** The client has all of its answer, and what it sends next is a new request. */
export function noteServed(state: ClientState): void {
  state.asked?.passed();
  state.asked = null;
}
