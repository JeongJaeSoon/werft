import {
  createPostgresAccountNeedStore,
  createPostgresAssistantRoutineCalls,
  createPostgresCodeChannelAsker,
  createPostgresProgressNoteStore,
  createPostgresRepositoryCommandStore,
  createPostgresThreadPeopleReader,
  createPostgresThreadPostStore,
  createPostgresWaitArmStore,
  createPostgresWerftStatusStore,
  type Database,
  sessionResponseLanguage,
} from "@werft-ai/db";
import { createAssistantRoutines } from "@werft-ai/platform";

export function wireWerftMcpStores(
  db: Database,
  consoleOrigin: string | null = null,
) {
  return {
    statusStore: createPostgresWerftStatusStore(db),
    progressNotes: createPostgresProgressNoteStore(db),
    codeChannels: createPostgresCodeChannelAsker(db),
    threadPeople: createPostgresThreadPeopleReader(db),
    repositoryCommands: createPostgresRepositoryCommandStore(db),
    waitArms: createPostgresWaitArmStore(db),
    threadPosts: createPostgresThreadPostStore(db),
    accountNeeds: createPostgresAccountNeedStore(db),
    ownRoutines: createAssistantRoutines({
      calls: createPostgresAssistantRoutineCalls(db),
      consoleOrigin,
    }),
    responseLanguageOf: (sessionId: string) =>
      sessionResponseLanguage(db, sessionId),
  };
}
