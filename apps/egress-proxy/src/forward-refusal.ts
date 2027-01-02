import type { EgressProxyOptions } from "./proxy-options.ts";
import type { ClientState } from "./proxy-state.ts";
import { reportable } from "./proxy-words.ts";

/**
 * Notes what the forward port did not let through. The control API's own
 * calls are the worker's, not its commands', and are left out.
 */
export function noteForwardRefusal(
  { refusals }: Pick<EgressProxyOptions, "refusals">,
  { lane, remote }: Pick<ClientState, "lane" | "remote">,
  status: number,
  host?: string,
): void {
  if (lane === "control") return;
  refusals?.note(
    remote,
    status !== 403
      ? { kind: "unanswered" }
      : host !== undefined && reportable(host)
        ? { kind: "address", host }
        : { kind: "other" },
  );
}
