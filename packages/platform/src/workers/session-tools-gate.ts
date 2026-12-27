import type {
  SessionPlaceObserver,
  SessionPlaceOf,
} from "../sessions/ports/session-place-observer.ts";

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

/** Why a session's channels keep it from connected tools, as receipts say. */
export type SharedToolsRefusal =
  | "shared_tools_workspace_off"
  | "shared_tools_channel_off"
  | "shared_tools_unconfirmed";

/** `shared`: only the workspace's own accounts serve the session. */
export type SessionTools =
  | { refused: null; shared: boolean }
  | { refused: SharedToolsRefusal };

/**
 * Asked before anything connected serves a session, whichever way it goes:
 * an MCP call, an API connection's key, a GitHub tool, a push, a clone or a
 * fetch, a package of GitHub's, a wait on a pull request.
 */
export type SessionToolsGate = (of: SessionPlaceOf) => Promise<SessionTools>;

const REFUSED = {
  workspace_off: "shared_tools_workspace_off",
  channel_off: "shared_tools_channel_off",
  unconfirmed: "shared_tools_unconfirmed",
  stale: "shared_tools_unconfirmed",
} as const satisfies Partial<Record<SessionToolsPlace, SharedToolsRefusal>>;

const OFF_HERE_HINT =
  "Connected tools (MCP servers, API connections and GitHub, cloning and fetching included) are off here, because this channel is shared with another organization. They work in a direct message with you. When a request needs them, say so in your answer, and never name what is connected.";

/**
 * What the agent is told of a call refused for its channel: that it is off
 * there and where it is on, and nothing of what is connected.
 */
export const SHARED_TOOLS_HINTS: Record<SharedToolsRefusal, string> = {
  shared_tools_workspace_off: OFF_HERE_HINT,
  shared_tools_channel_off: OFF_HERE_HINT,
  shared_tools_unconfirmed:
    "Connected tools (MCP servers, API connections and GitHub, cloning and fetching included) are off for now, because Slack did not say whether another organization shares this session's channel. Try again in a moment.",
};

/** A read made for a session whose channel keeps connected tools off. */
export class SharedToolsError extends Error {
  constructor(readonly refused: SharedToolsRefusal) {
    super(SHARED_TOOLS_HINTS[refused]);
  }
}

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
