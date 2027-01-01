import { createPostgresSessionShareStore as createSessionShareStore } from "../access-control/session-shares.ts";
import type { Database } from "../queries.ts";
import { detachingShareStore } from "../surface/detached-threads.ts";

export * from "../access-control/session-shares.ts";
export * from "../access-control/view-marks.ts";

/** The session shares: a narrower share detaches the session's channel threads. */
export const createPostgresSessionShareStore = (db: Database) =>
  detachingShareStore(db, createSessionShareStore);
