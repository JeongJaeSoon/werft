import type {
  SessionPlaceOf,
  SessionToolsGate,
  SharedToolsRefusal,
} from "../access-control/index.ts";
import type { SessionPlaceObserver } from "../sessions/ports/session-place-observer.ts";

/**
 * Whether the Slack channels a session was in let it use connected tools: MCP
 * servers, API connections and GitHub. `shared`: another organization shares
 * one, where only the workspace's own accounts serve. `workspace_off` and
 * `channel_off`: who has not turned tools on for one so shared.
 * `unconfirmed`: Slack never said who shares one; `stale`: it said so too
 * long ago.
 */
export type SessionToolsPlace =
  | "open"
  | "shared"
  | "workspace_off"
  | "channel_off"
  | "unconfirmed"
  | "stale";

const REFUSED = {
  workspace_off: "shared_tools_workspace_off",
  channel_off: "shared_tools_channel_off",
  unconfirmed: "shared_tools_unconfirmed",
  stale: "shared_tools_unconfirmed",
} as const satisfies Partial<Record<SessionToolsPlace, SharedToolsRefusal>>;

/** The proxies that ask give an answer 4 s. */
const SLACK_WAIT_MS = 2_000;

export function createSessionToolsGate(deps: {
  placeOf(of: SessionPlaceOf): Promise<SessionToolsPlace>;
  observePlace: SessionPlaceObserver;
  waitMs?: number;
}): SessionToolsGate {
  /** One ask at a time for a session, however many of its calls wait. */
  const asking = new Map<string, Promise<void>>();
  const askSlack = async (of: SessionPlaceOf): Promise<void> => {
    const key = JSON.stringify(of);
    let asked = asking.get(key);
    if (asked === undefined) {
      asked = deps.observePlace
        .observe(of, { asked: [], staleOnly: true })
        .catch(() => undefined)
        .finally(() => asking.delete(key));
      asking.set(key, asked);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, deps.waitMs ?? SLACK_WAIT_MS);
    });
    await Promise.race([asked, waited]);
    clearTimeout(timer);
  };
  return async (of) => {
    let place = await deps.placeOf(of);
    if (place === "stale" || place === "unconfirmed") {
      await askSlack(of);
      place = await deps.placeOf(of);
    }
    return place === "open" || place === "shared"
      ? { refused: null, shared: place === "shared" }
      : { refused: REFUSED[place] };
  };
}
