import type {
  MemoryAccess,
  MemoryFolderKind,
  RequesterKind,
  SlackUserKind,
} from "@werft-ai/contracts";
import { lowestMemoryAccess } from "./document-machine.ts";

/** Whose memory a folder is. An agent has at most one folder of each key. */
export type MemoryFolderKey =
  | { kind: "everyone" }
  | { kind: "team"; teamId: string }
  | { kind: "person"; userId: string }
  | { kind: "channel"; slackTeamId: string; channelId: string }
  | { kind: "shared_channel"; slackTeamId: string; channelId: string };

/** A folder of an agent's memory, by its row's id. */
export type HeldMemoryFolder = { id: string; key: MemoryFolderKey };

type Channel = { slackTeamId: string; channelId: string };

/**
 * Who reads what a turn answers, in one place it answers in. A person's
 * `teamId` is the agent's managing team when they are inside it now.
 */
export type MemoryAudience =
  /** Every member of the workspace may read it: in a channel, a public one. */
  | ({ kind: "workspace" } & Partial<Channel>)
  /** The agent's managing team alone. */
  | { kind: "managing_team"; teamId: string }
  /** One member: their direct message, or a session only they see. */
  | { kind: "person"; userId: string; teamId: string | null }
  /** The person the workspace's assistant works for here. */
  | { kind: "assistant"; userId: string }
  /** Those in a private channel, all members of the workspace's company. */
  | ({ kind: "channel" } & Channel)
  /** Those in a channel with someone from outside in it. */
  | ({ kind: "shared_channel" } & Channel)
  /** Some members, who are not one team, one person or one channel. */
  | { kind: "members" }
  /** Not known for certain. */
  | { kind: "unknown" };

/** The one member who reads what is said there; null where others may too. */
export const soleReaderOf = (audience: MemoryAudience): string | null =>
  audience.kind === "person" || audience.kind === "assistant"
    ? audience.userId
    : null;

/**
 * The folders of each audience: which it reads, and which its new memories go
 * to. An audience with no row does not compile, and reads nothing.
 */
export const MEMORY_FOLDER_TABLE = {
  workspace: { reads: ["everyone"], writes: "everyone" },
  managing_team: { reads: ["everyone", "team"], writes: "team" },
  person: { reads: ["everyone", "team", "person"], writes: "person" },
  assistant: { reads: ["person"], writes: "person" },
  channel: { reads: ["everyone", "channel"], writes: "channel" },
  shared_channel: { reads: ["shared_channel"], writes: "shared_channel" },
  members: { reads: ["everyone"], writes: null },
  unknown: { reads: [], writes: null },
} as const satisfies Record<
  MemoryAudience["kind"],
  { reads: readonly MemoryFolderKind[]; writes: MemoryFolderKind | null }
>;

export const memoryFolderKeyText = (key: MemoryFolderKey): string => {
  switch (key.kind) {
    case "everyone":
      return "everyone";
    case "team":
      return `team:${key.teamId}`;
    case "person":
      return `person:${key.userId}`;
    case "channel":
    case "shared_channel":
      return `${key.kind}:${key.slackTeamId}:${key.channelId}`;
  }
};

/**
 * What a turn's worker names a folder of `kind`. A channel's two folders are
 * never read together and share a name: the agent, and whoever reads what it
 * says, is not told that the channel has another.
 */
export const MEMORY_FOLDER_DIRECTORIES = {
  everyone: "everyone",
  team: "team",
  person: "me",
  channel: "channel",
  shared_channel: "channel",
} as const satisfies Record<MemoryFolderKind, string>;

export type MemoryFolderDirectory =
  (typeof MEMORY_FOLDER_DIRECTORIES)[MemoryFolderKind];

export const sameMemoryFolder = (a: MemoryFolderKey, b: MemoryFolderKey) =>
  memoryFolderKeyText(a) === memoryFolderKeyText(b);

/** The audience's own folder of `kind`; null when it has none of that kind. */
function folderOf(
  audience: MemoryAudience,
  kind: MemoryFolderKind,
): MemoryFolderKey | null {
  switch (kind) {
    case "everyone":
      return { kind };
    case "team":
      return (audience.kind === "managing_team" ||
        audience.kind === "person") &&
        audience.teamId !== null
        ? { kind, teamId: audience.teamId }
        : null;
    case "person":
      return audience.kind === "person" || audience.kind === "assistant"
        ? { kind, userId: audience.userId }
        : null;
    case "channel":
    case "shared_channel":
      return audience.kind === "channel" || audience.kind === "shared_channel"
        ? {
            kind,
            slackTeamId: audience.slackTeamId,
            channelId: audience.channelId,
          }
        : null;
  }
}

const readsOf = (audience: MemoryAudience): MemoryFolderKey[] =>
  MEMORY_FOLDER_TABLE[audience.kind].reads.flatMap(
    (kind) => folderOf(audience, kind) ?? [],
  );

const audienceText = (audience: MemoryAudience): string =>
  JSON.stringify([
    audience.kind,
    MEMORY_FOLDER_TABLE[audience.kind].reads.map((kind) => {
      const folder = folderOf(audience, kind);
      return folder === null ? null : memoryFolderKeyText(folder);
    }),
  ]);

/**
 * The folders for a turn read by all of `audiences` at once: what every one of
 * them may read, and a folder to write only when they are one and the same.
 */
export function memoryFoldersFor(audiences: readonly MemoryAudience[]): {
  read: MemoryFolderKey[];
  write: MemoryFolderKey | null;
} {
  const [first, ...rest] = audiences;
  if (first === undefined) return { read: [], write: null };
  const read = readsOf(first).filter((folder) =>
    rest.every((other) =>
      readsOf(other).some((one) => sameMemoryFolder(one, folder)),
    ),
  );
  const writes = MEMORY_FOLDER_TABLE[first.kind].writes;
  const alone = rest.every(
    (other) => audienceText(other) === audienceText(first),
  );
  return {
    read,
    write: alone && writes !== null ? folderOf(first, writes) : null,
  };
}

/**
 * The folders someone from outside the company may read or be answered with: a
 * guest may be in the managing team, and anyone in a public channel is told
 * what is everyone's.
 */
const GUESTS_MAY_READ: ReadonlySet<MemoryFolderKind> = new Set([
  "everyone",
  "team",
  "shared_channel",
]);

/** `folder`, unless what is `keptFromGuests` could be read in it by one. */
export const folderKeptFromGuests = (
  folder: MemoryFolderKey | null,
  keptFromGuests: boolean,
): MemoryFolderKey | null =>
  folder !== null && keptFromGuests && GUESTS_MAY_READ.has(folder.kind)
    ? null
    : folder;

/**
 * What the folders a turn is handed are judged on, when it is handed out and
 * again when it hands files in. What could not be read is `unknown`.
 */
export type MemoryTurnReach = {
  agentAccess: MemoryAccess;
  ceiling: MemoryAccess;
  /** Everywhere the turn's answer may be read. */
  audiences: readonly MemoryAudience[];
  requesterKind: RequesterKind | "unknown";
  /** The widest kind among those whose words the turn takes in; null for no one Slack knows. */
  askerKind: SlackUserKind | "unknown" | null;
  preview: boolean;
  conversation: boolean;
  /**
   * Whose the folders and the direct messages are that the session took in
   * before this turn, which its transcript still holds. `unknown` when a turn
   * took in what no folder says the readers of, or someone from outside spoke
   * in a session members read.
   */
  taken: readonly MemoryFolderKey[] | "unknown";
  /**
   * The session updates a repository's packages, or goes on from one that did:
   * where the repository is vulnerable is written in no folder a guest reads.
   */
  keptFromGuests: boolean;
};

export type MemoryPlan = {
  read: MemoryFolderKey[];
  /** The one folder of `read` the turn may write; null for none. */
  write: MemoryFolderKey | null;
};

const NOTHING: MemoryPlan = { read: [], write: null };

const isMember = (kind: MemoryTurnReach["askerKind"]) =>
  kind === null || kind === "member";

/**
 * The folders of the agent's memory a turn reads, and the one it writes. Who
 * reads the answer decides, never who asked. A turn writes only where every
 * reader could have read all the session took in, or the folder would tell
 * them what they were not shown.
 */
export function memoryPlanOf(turn: MemoryTurnReach): MemoryPlan {
  const access = lowestMemoryAccess(turn.agentAccess, turn.ceiling);
  if (access === "off") return NOTHING;
  const routine = turn.requesterKind === "routine";
  const sharedOnly =
    turn.audiences.length > 0 &&
    turn.audiences.every(({ kind }) => kind === "shared_channel");
  // Someone from outside spoke where only members were thought to be. A
  // routine's instructions are not a reader: they only keep it from writing.
  if (!routine && !isMember(turn.askerKind) && !sharedOnly) return NOTHING;
  const { read, write: own } = memoryFoldersFor(turn.audiences);
  const write = folderKeptFromGuests(own, turn.keptFromGuests);
  const { taken } = turn;
  const writes =
    access === "read_write" &&
    write !== null &&
    (turn.requesterKind === "user" || (routine && isMember(turn.askerKind))) &&
    turn.askerKind !== "unknown" &&
    !turn.preview &&
    !turn.conversation &&
    taken !== "unknown" &&
    taken.every((folder) => read.some((one) => sameMemoryFolder(one, folder)));
  return { read, write: writes ? write : null };
}

/**
 * What someone who asks a turn to remember something is told of it: that it is
 * saved `here`, that a `new_thread` would save it, that it is saved
 * `nowhere`, or that nothing is for what the session holds of a package
 * `update` alone. Null while the agent has no memory at all.
 */
export type MemorySaving = "here" | "new_thread" | "nowhere" | "update";

/** What a turn is told whose session's words of a package update are not saved. */
export const UPDATE_NOT_SAVED =
  "This session now holds what a package update says of vulnerable packages, and guests may read the memory you would save to: nothing more of this session is saved there, what you wrote in this turn included. When you would save something, or someone asks you to remember, change or forget something, never say or suggest that it was done: say in one line that it was not saved, and that this is why.";

/** `asker`: the kind of the turn's own requester, whoever else it takes in. */
export function memorySavingOf(
  turn: MemoryTurnReach,
  asker: MemoryTurnReach["askerKind"],
): MemorySaving | null {
  if (lowestMemoryAccess(turn.agentAccess, turn.ceiling) === "off") return null;
  if (memoryPlanOf(turn).write !== null) return "here";
  const open = { ...turn, keptFromGuests: false };
  if (memoryPlanOf(open).write !== null) return "update";
  const anew = memoryPlanOf({ ...open, askerKind: asker, taken: [] });
  return anew.write === null ? "nowhere" : "new_thread";
}

/** `MemoryPlan` as a turn's `memory_access`. */
export const memoryAccessOfPlan = (plan: MemoryPlan): MemoryAccess =>
  plan.read.length === 0
    ? "off"
    : plan.write === null
      ? "read_only"
      : "read_write";
