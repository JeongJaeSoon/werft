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

/** Whose request a turn runs, or whose words it was given besides. */
export type AskedBy =
  | "starter"
  | "inside"
  | "outside"
  | "words_inside"
  | "words_outside"
  | "guest"
  | "key_inside"
  | "key_outside"
  | "routine"
  /** By who wrote it; `unknown`: they linked no GitHub account. */
  | "comment_inside"
  | "comment_outside"
  | "comment_unknown"
  | "agent_itself";

const NONE = [] as const;
const SHARED = ["workspace"] as const;
const AGENT = ["agent", "workspace"] as const;
const OWN = ["mine", "agent", "workspace"] as const;
const OWN_NOT_AGENT = ["mine", "workspace"] as const;

const ASKED_IN_MINE = {
  starter: OWN,
  inside: AGENT,
  outside: SHARED,
  words_inside: AGENT,
  words_outside: SHARED,
  guest: NONE,
  key_inside: AGENT,
  key_outside: SHARED,
  routine: AGENT,
  comment_inside: AGENT,
  comment_outside: SHARED,
  comment_unknown: SHARED,
  agent_itself: OWN,
} as const;
const ASKED_IN_TEAM = {
  ...ASKED_IN_MINE,
  starter: AGENT,
  agent_itself: AGENT,
} as const;
const everyone = (connections: readonly Connection[]) =>
  ({
    starter: connections,
    inside: connections,
    outside: connections,
    words_inside: connections,
    words_outside: connections,
    guest: NONE,
    key_inside: connections,
    key_outside: connections,
    routine: connections,
    comment_inside: connections,
    comment_outside: connections,
    comment_unknown: connections,
    agent_itself: connections,
  }) as const;
const ASKED_IN_CHANNEL = {
  ...everyone(AGENT),
  key_outside: SHARED,
  comment_outside: SHARED,
  comment_unknown: SHARED,
} as const;

/**
 * The connections of a call, by where its session answers and whose request
 * the turn is: finer than the page prints, and written by hand as the rest.
 */
export const CONNECTIONS_BY_ASKER: Record<
  string,
  Readonly<Record<AskedBy, readonly Connection[]>>
> = {
  "mine.inside": ASKED_IN_MINE,
  "mine.outside": {
    ...everyone(SHARED),
    starter: OWN_NOT_AGENT,
    agent_itself: OWN_NOT_AGENT,
  },
  "dm.inside": ASKED_IN_MINE,
  "team.inside": ASKED_IN_TEAM,
  "team.outside": everyone(SHARED),
  "chosen.people": everyone(SHARED),
  "public_channel.account_on": ASKED_IN_CHANNEL,
  "public_channel.account_off": everyone(SHARED),
  "public_channel.account_paused": everyone(SHARED),
  "public_channel.guest": everyone(SHARED),
  "private_channel.account_on": ASKED_IN_CHANNEL,
  "shared_channel.tools_on": everyone(SHARED),
  "shared_channel.tools_off": everyone(NONE),
};

/**
 * The connections of the workspace's assistant, which works in a person's own
 * direct message alone, a routine of theirs too: by whether the server takes
 * an account.
 */
export const ASSISTANT_CONNECTIONS = {
  takes_account: ["mine"],
  takes_none: ["mine", "workspace"],
} as const satisfies Record<string, readonly Connection[]>;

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
