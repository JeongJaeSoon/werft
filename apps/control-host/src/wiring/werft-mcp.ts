import {
  createPostgresAccountNeedStore,
  createPostgresAssistantRoutineCalls,
  createPostgresCodeChannelAsker,
  createPostgresProgressNoteStore,
  createPostgresRepositoryCommandStore,
  createPostgresThreadPeopleReader,
  createPostgresThreadPostStore,
  createPostgresWaitArmStore,
  type Database,
  sessionResponseLanguage,
} from "@werft-ai/db";
import { createAssistantRoutines } from "@werft-ai/platform";
import { wireCompanyMasking } from "./masking-rules.ts";

export function wireWerftMcpStores(
  db: Database,
  consoleOrigin: string | null = null,
) {
  return {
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
      checked: wireCompanyMasking(db).checked,
    }),
    responseLanguageOf: (sessionId: string) =>
      sessionResponseLanguage(db, sessionId),
  };
}
