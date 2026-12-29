import { servedTitle } from "../conversations/index.ts";
import {
  createPackageFindingsStoreWith,
  createPackageSecurityStoreWith,
} from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import { updatesRoutine } from "../routines/index.ts";
import { enqueueMemberNotice } from "./member-notices.ts";

/** The package security screen, a deleted source's title withheld. */
export const createPostgresPackageSecurityStore = (db: Database) =>
  createPackageSecurityStoreWith(db, { servedTitle, updatesRoutine });

/** What is found in the packages sessions took, telling people of an alert. */
export const createPostgresPackageFindingsStore = (db: Database) =>
  createPackageFindingsStoreWith(db, enqueueMemberNotice);
