import {
  createPostgresRepositoryCommandStore,
  createPostgresWaitArmStore,
  createPostgresWerftStatusStore,
  type Database,
  sessionResponseLanguage,
} from "@werft-ai/db";

export function wireWerftMcpStores(db: Database) {
  return {
    statusStore: createPostgresWerftStatusStore(db),
    repositoryCommands: createPostgresRepositoryCommandStore(db),
    waitArms: createPostgresWaitArmStore(db),
    responseLanguageOf: (sessionId: string) =>
      sessionResponseLanguage(db, sessionId),
  };
}
