import {
  createPostgresAccountNeedStore,
  createPostgresCodeChannelAsker,
  createPostgresProgressNoteStore,
  createPostgresRepositoryCommandStore,
  createPostgresThreadPeopleReader,
  createPostgresThreadPostStore,
  createPostgresWaitArmStore,
  type Database,
  sessionResponseLanguage,
} from "@werft-ai/db";

export function wireWerftMcpStores(db: Database) {
  return {
    progressNotes: createPostgresProgressNoteStore(db),
    codeChannels: createPostgresCodeChannelAsker(db),
    threadPeople: createPostgresThreadPeopleReader(db),
    repositoryCommands: createPostgresRepositoryCommandStore(db),
    waitArms: createPostgresWaitArmStore(db),
    threadPosts: createPostgresThreadPostStore(db),
    accountNeeds: createPostgresAccountNeedStore(db),
    responseLanguageOf: (sessionId: string) =>
      sessionResponseLanguage(db, sessionId),
  };
}
