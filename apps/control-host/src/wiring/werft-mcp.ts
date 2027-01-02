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
import type { wireAuthorization } from "./authorization.ts";

export function wireWerftMcpStores(
  db: Database,
  consoleOrigin: string | null = null,
  members?: Pick<
    ReturnType<typeof wireAuthorization>["channelMembers"],
    "membershipNow"
  >,
) {
  return {
    progressNotes: createPostgresProgressNoteStore(db),
    codeChannels: createPostgresCodeChannelAsker(db),
    threadPeople: createPostgresThreadPeopleReader(db),
    repositoryCommands: createPostgresRepositoryCommandStore(db),
    waitArms: createPostgresWaitArmStore(db),
    threadPosts: createPostgresThreadPostStore(db, members?.membershipNow),
    accountNeeds: createPostgresAccountNeedStore(db),
    ownRoutines: createAssistantRoutines({
      calls: createPostgresAssistantRoutineCalls(db),
      consoleOrigin,
    }),
    responseLanguageOf: (sessionId: string) =>
      sessionResponseLanguage(db, sessionId),
  };
}
