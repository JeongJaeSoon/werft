import {
  createPostgresPackageSecurityStore,
  type Database,
} from "@werft-ai/db";
import { createPackageUpdates } from "@werft-ai/platform";

/** What a routine that updates packages has to do, over Postgres. */
export const wirePackageUpdates = (db: Database) =>
  createPackageUpdates(createPostgresPackageSecurityStore(db));
