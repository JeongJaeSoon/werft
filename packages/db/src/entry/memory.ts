import type { DeletionRecords } from "@werft-ai/platform";
import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import { sortMemory } from "../conversations/sort-memory.ts";
import { conversationTurnMemory } from "../conversations/turn-voices.ts";
import { createTalkToldStoreWith } from "../conversations/web-task-drafts.ts";
import { createWorkReadStoreWith } from "../conversations/work-reads.ts";
import { createMemoryFileStoreWith } from "../memory/memory-files.ts";
import { createMemoryStoreWith } from "../memory/memory-store.ts";
import type { Database } from "../queries.ts";
import { memoryChannels } from "../surface/memory-channels.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";

export * from "../memory/access-settings.ts";
export { purgeMemoryOfDeletedAgents } from "../memory/agent-purge.ts";
export * from "../memory/deletion-replay.ts";
export { purgeDepartedMemory } from "../memory/departed-purge.ts";
export * from "../memory/memory-store.ts";
export * from "../memory/refusal-list.ts";
export { memoryCeilingSection } from "../memory/setting-section.ts";

/** The agents' memory, judging who reads a turn's answers by its Slack channels. */
export const createPostgresMemoryStore = (
  db: Database,
  deletions: DeletionRecords,
  merge?: Parameters<typeof createMemoryStoreWith>[4],
) =>
  createMemoryStoreWith(
    db,
    slackSessionPlaceParticipation,
    deletions,
    conversationTurnMemory,
    merge,
  );

/** What a DM's turns held, judging the DM's readers by the same. */
export const createPostgresTalkToldStore = (db: Database) =>
  createTalkToldStoreWith(db, slackSessionPlaceParticipation);

/** What an agent was told of its other work, by the same Slack channels. */
export const createPostgresWorkReadStore = (db: Database) =>
  createWorkReadStoreWith(db, slackSessionPlaceParticipation);

/** The agents' memory files a person reads and changes, by the same channels. */
export const createPostgresMemoryFileStore = (
  db: Database,
  deletions: DeletionRecords,
) =>
  createMemoryFileStoreWith(db, memoryChannels, deletions, (viewer) =>
    sessionSources.servedTitle("sessions", { db, viewer }),
  );

/** `sortMemory`, by the same Slack channels. */
export const sortAgentMemory = (
  db: Database,
  slack: Parameters<typeof sortMemory>[2],
) => sortMemory(db, slackSessionPlaceParticipation, slack);
