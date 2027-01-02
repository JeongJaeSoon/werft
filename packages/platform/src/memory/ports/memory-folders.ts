import {
  MEMORY_ACCESS_VALUES,
  type MemoryAccess,
  type MemoryFolderKind,
} from "@werft-ai/contracts";

export const lowestMemoryAccess = (
  ...levels: readonly MemoryAccess[]
): MemoryAccess =>
  MEMORY_ACCESS_VALUES[
    Math.min(...levels.map((level) => MEMORY_ACCESS_VALUES.indexOf(level)))
  ] as MemoryAccess;

/** Whose memory a folder is. An agent has at most one folder of each key. */
export type MemoryFolderKey =
  | { kind: "everyone" }
  | { kind: "team"; teamId: string }
  | { kind: "person"; userId: string }
  | { kind: "channel"; slackTeamId: string; channelId: string }
  | { kind: "shared_channel"; slackTeamId: string; channelId: string };

/** A folder of an agent's memory, by its row's id. */
export type HeldMemoryFolder = { id: string; key: MemoryFolderKey };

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
