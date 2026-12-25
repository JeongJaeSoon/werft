import {
  createPostgresCodeChannelAsker,
  createPostgresProgressNoteStore,
  createPostgresRepositoryCommandStore,
  createPostgresThreadPeopleReader,
  createPostgresWaitArmStore,
  createPostgresWerftStatusStore,
  type Database,
  sessionResponseLanguage,
} from "@werft-ai/db";

export function wireWerftMcpStores(db: Database) {
  return {
    statusStore: createPostgresWerftStatusStore(db),
    progressNotes: createPostgresProgressNoteStore(db),
    codeChannels: createPostgresCodeChannelAsker(db),
    threadPeople: createPostgresThreadPeopleReader(db),
    repositoryCommands: createPostgresRepositoryCommandStore(db),
    waitArms: createPostgresWaitArmStore(db),
    responseLanguageOf: (sessionId: string) =>
      sessionResponseLanguage(db, sessionId),
  };
}
