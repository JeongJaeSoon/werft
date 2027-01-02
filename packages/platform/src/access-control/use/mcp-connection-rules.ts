import type { AgentAccountOff } from "@werft-ai/contracts";
import type {
  McpAskedFromOutside,
  McpChannelGuests,
  McpConnectionOwner,
  McpPlace,
} from "../ports/mcp-connection-facts.ts";

/**
 * Whose connection an MCP call uses: the person's own, else the agent's, else
 * the workspace's. Where the answer is read and who asked never change that
 * order; they only leave connections out.
 */
const ORDER = ["user", "agent", "workspace"] as const;

/** What has to hold of one place for a connection to serve an answer there. */
type Rule =
  | "yes"
  | "no"
  /** Whoever started the session and everyone it listens to is inside the agent. */
  | "everyone_inside"
  /** The channel's managers turned it on, and no guest is known or feared in it. */
  | "on_without_guests";

/** One place an answer is read, with what its rules ask about. */
type Reading =
  | { in: "personal" | "team_web"; insideAgent: boolean }
  | { in: "wide_web" | "shared_channel" }
  | { in: "channel"; on: boolean; guests: McpChannelGuests };

/**
 * `user` is there only once every word the call acts on is that person's own,
 * which is read with the connection (`McpConnectionFacts`).
 */
const PLACES: Record<Reading["in"], Record<McpConnectionOwner, Rule>> = {
  personal: { user: "yes", agent: "everyone_inside", workspace: "yes" },
  team_web: { user: "no", agent: "everyone_inside", workspace: "yes" },
  wide_web: { user: "no", agent: "no", workspace: "yes" },
  channel: { user: "no", agent: "on_without_guests", workspace: "yes" },
  shared_channel: { user: "no", agent: "no", workspace: "yes" },
};

/** What a turn no person asked for in person leaves out, wherever it is read. */
const LEFT_OUT_BY_ASKER: Record<string, readonly McpConnectionOwner[]> = {
  api_key: ["user"],
  routine: ["user"],
};

/**
 * What a turn leaves out, wherever it is read, that a key asked for whose
 * maker, or a comment on GitHub whose writer, is not known to be inside.
 */
const LEFT_OUT_FROM_OUTSIDE: readonly McpConnectionOwner[] = ["agent"];

/** Where a call's answer is read and who asked for it, as far as it is known. */
export type McpSituation = {
  /** Null while it was not read: taken as the widest. */
  place: McpPlace | null;
  /** The kind of requester the running turn goes back to. */
  askedBy: string | null;
  /** `McpConnectionFacts.askedFromOutside`. */
  askedFromOutside: McpAskedFromOutside;
  /** Anyone in any of its channels who is a guest or of another organization. */
  guests: McpChannelGuests;
  /** Another organization reads a channel of it. */
  shared?: boolean;
};

function readingsOf({ place, guests, shared }: McpSituation): Reading[] {
  const wide: Reading = { in: "wide_web" };
  const outside: Reading[] = shared === true ? [{ in: "shared_channel" }] : [];
  if (place === null) return [wide, ...outside];
  if (place.kind !== "channels") {
    return [
      place.kind === "wide_web"
        ? wide
        : { in: place.kind, insideAgent: place.insideAgent },
      ...outside,
    ];
  }
  const channels = place.channels.map(
    ({ agentAccount }): Reading => ({
      in: "channel",
      on: agentAccount === "on",
      guests,
    }),
  );
  return [...(channels.length === 0 ? [wide] : channels), ...outside];
}

function holds(rule: Rule, reading: Reading): boolean {
  switch (rule) {
    case "yes":
      return true;
    case "no":
      return false;
    case "everyone_inside":
      return "insideAgent" in reading && reading.insideAgent === true;
    case "on_without_guests":
      return (
        reading.in === "channel" &&
        reading.on === true &&
        reading.guests === "absent"
      );
  }
}

/** Whether `owner`'s connection may serve the call, were it connected. */
export const mcpConnectionServes = (
  owner: McpConnectionOwner,
  situation: McpSituation,
): boolean =>
  !LEFT_OUT_BY_ASKER[situation.askedBy ?? ""]?.includes(owner) &&
  (situation.askedFromOutside === null ||
    !LEFT_OUT_FROM_OUTSIDE.includes(owner)) &&
  // Its answer reaches every one of them, so each has to allow it.
  readingsOf(situation).every((reading) =>
    holds(PLACES[reading.in][owner], reading),
  );

/**
 * What the agent is told, ahead of a turn, of servers that only its own
 * account is connected to and that the turn may not use it at. `named`: the
 * servers may be named with it. Null where nothing is said, as to someone who
 * asks from outside.
 */
export type AgentAccountSaid = {
  say: AgentAccountOff["todo"] | "ask_manager" | "not_for_comment" | "not_here";
  named: boolean;
} | null;

export function agentAccountSaid(situation: McpSituation): AgentAccountSaid {
  const { place, askedFromOutside, guests } = situation;
  if (
    askedFromOutside === "comment" &&
    mcpConnectionServes("agent", {
      ...situation,
      askedFromOutside: null,
      guests: guests === "unknown" ? "absent" : guests,
    })
  ) {
    return { say: "not_for_comment", named: false };
  }
  switch (place?.todo) {
    case "new_key":
      return place.outsidersKey === true
        ? { say: "ask_manager", named: false }
        : { say: "new_key", named: place.kind !== "channels" };
    case "new_session":
      return place.outsiderReads === true
        ? { say: "not_here", named: false }
        : { say: "new_session", named: true };
    default:
      return null;
  }
}

/** The connection the call uses of those there are; null for none. */
export const chosenMcpConnection = (
  situation: McpSituation,
  connected: Record<McpConnectionOwner, boolean>,
): McpConnectionOwner | null =>
  ORDER.find(
    (owner) => connected[owner] && mcpConnectionServes(owner, situation),
  ) ?? null;

/**
 * Whether the workspace's connection is there for the agent at all: the
 * assistant calls with its person's own account or none, so only a server that
 * takes no account serves it without one.
 */
export const workspaceAccountServes = (of: {
  assistant: boolean;
  authKind: string;
}): boolean => !of.assistant || of.authKind === "none";

/**
 * Whether a person's own account may go out in a session of this permission
 * mode: only where its engine's classifier judges each call, or the person is
 * asked. `plan`, `bypassPermissions` or a mode not known has neither.
 */
export const ownAccountMode = (mode: unknown): boolean =>
  mode === "auto" || mode === "default";
