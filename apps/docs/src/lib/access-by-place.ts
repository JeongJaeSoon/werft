/**
 * What an agent uses, by where its work was asked for: the answers the product
 * is expected to give, written down by hand and never worked out from its
 * rules. The page's picture and tables print them, and
 * tests/docs-access-by-place.test.ts asks the product the same questions. It
 * imports nothing, so anything may read it.
 */

export type Connection = "mine" | "agent" | "workspace";
export type Folder = "everyone" | "team" | "me" | "channel" | "outsiders";
/** Where the answer goes. */
export type Answers = "screen" | "thread" | "routine_channel" | "giver" | "api";
/** Who reads it in Werft. */
export type Readers =
  | "me"
  | "starter_and_inside"
  | "inside"
  | "starter_and_chosen"
  | "agent_users"
  | "channel_members"
  | "both_agents";

export type AccessCase = {
  /** In the order tried: the next one when the server has no such connection. */
  connections: readonly Connection[];
  reads: readonly Folder[];
  writes: Folder | null;
  answers: Answers;
  readers: Readers;
};

export const PLACES = {
  mine: {
    inside: {
      connections: ["mine", "agent", "workspace"],
      reads: ["everyone", "team", "me"],
      writes: "me",
      answers: "screen",
      readers: "me",
    },
    outside: {
      connections: ["mine", "workspace"],
      reads: ["everyone", "me"],
      writes: "me",
      answers: "screen",
      readers: "me",
    },
  },
  team: {
    inside: {
      connections: ["agent", "workspace"],
      reads: ["everyone", "team"],
      writes: "team",
      answers: "screen",
      readers: "starter_and_inside",
    },
    outside: {
      connections: ["workspace"],
      reads: ["everyone"],
      writes: null,
      answers: "screen",
      readers: "starter_and_inside",
    },
  },
  chosen: {
    any: {
      connections: ["workspace"],
      reads: ["everyone"],
      writes: null,
      answers: "screen",
      readers: "starter_and_chosen",
    },
  },
  public_channel: {
    account_on: {
      connections: ["agent", "workspace"],
      reads: ["everyone"],
      writes: "everyone",
      answers: "thread",
      readers: "agent_users",
    },
    account_off: {
      connections: ["workspace"],
      reads: ["everyone"],
      writes: "everyone",
      answers: "thread",
      readers: "agent_users",
    },
  },
  private_channel: {
    account_on: {
      connections: ["agent", "workspace"],
      reads: ["everyone", "channel"],
      writes: "channel",
      answers: "thread",
      readers: "channel_members",
    },
    account_off: {
      connections: ["workspace"],
      reads: ["everyone", "channel"],
      writes: "channel",
      answers: "thread",
      readers: "channel_members",
    },
  },
  outsiders: {
    guest: {
      connections: ["workspace"],
      reads: ["outsiders"],
      writes: "outsiders",
      answers: "thread",
      readers: "agent_users",
    },
    tools_off: {
      connections: [],
      reads: ["outsiders"],
      writes: "outsiders",
      answers: "thread",
      readers: "agent_users",
    },
    tools_on: {
      connections: ["workspace"],
      reads: ["outsiders"],
      writes: "outsiders",
      answers: "thread",
      readers: "agent_users",
    },
  },
  routine: {
    account_on: {
      connections: ["agent", "workspace"],
      reads: ["everyone"],
      writes: "everyone",
      answers: "routine_channel",
      readers: "agent_users",
    },
    account_off: {
      connections: ["workspace"],
      reads: ["everyone"],
      writes: "everyone",
      answers: "routine_channel",
      readers: "agent_users",
    },
  },
  handed: {
    inside: {
      connections: ["agent", "workspace"],
      reads: [],
      writes: null,
      answers: "giver",
      readers: "both_agents",
    },
    outside: {
      connections: ["workspace"],
      reads: [],
      writes: null,
      answers: "giver",
      readers: "both_agents",
    },
    account_on: {
      connections: ["agent", "workspace"],
      reads: [],
      writes: null,
      answers: "giver",
      readers: "both_agents",
    },
    account_off: {
      connections: ["workspace"],
      reads: [],
      writes: null,
      answers: "giver",
      readers: "both_agents",
    },
  },
  api_key: {
    personal_inside: {
      connections: ["agent", "workspace"],
      reads: ["everyone", "team"],
      writes: null,
      answers: "api",
      readers: "starter_and_inside",
    },
    agent_inside: {
      connections: ["agent", "workspace"],
      reads: ["everyone"],
      writes: null,
      answers: "api",
      readers: "inside",
    },
    agent_outside: {
      connections: ["workspace"],
      reads: ["everyone"],
      writes: null,
      answers: "api",
      readers: "inside",
    },
    personal_outside: {
      connections: ["workspace"],
      reads: ["everyone"],
      writes: null,
      answers: "api",
      readers: "starter_and_inside",
    },
  },
} as const satisfies Record<string, Record<string, AccessCase>>;

export type Place = keyof typeof PLACES;

/** Every case, in the order the page shows them. */
export const CASES = Object.entries(PLACES).flatMap(([place, cases]) =>
  Object.entries(cases as Record<string, AccessCase>).map(([when, answer]) => ({
    id: `${place}.${when}`,
    place: place as Place,
    ...answer,
  })),
);

/** What happens to something on its way out, and who may change that. */
export const OUTGOING = {
  reply: { happens: "goes", changedBy: null },
  own_account_answer: { happens: "asked_each_time", changedBy: null },
  own_account_handoff: { happens: "asked_once_per_agent", changedBy: null },
  github: { happens: "judged", changedBy: "owner_or_manager" },
  allowed_address: { happens: "goes", changedBy: "owner" },
  other_address: { happens: "blocked", changedBy: "owner" },
  public_web_read: { happens: "read_only", changedBy: "owner" },
  secret: { happens: "own_address_only", changedBy: "owner_or_manager" },
} as const satisfies Record<
  string,
  { happens: string; changedBy: "owner" | "owner_or_manager" | null }
>;

/** What holds when more than one rule or place applies at once. */
export const OVERLAPS = {
  /** The first that says anything decides. */
  tool: ["agent", "not_turned_on", "owner", "server_default"],
  not_connected: "next",
  own_needs_sign_in: "next",
  agent_needs_sign_in: "stops",
  workspace_needs_sign_in: "stops",
  several_places: { reads: "common", writes: null },
} as const;
