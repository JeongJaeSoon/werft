import type { Database } from "../queries.ts";
import { createPostgresMaskingRepositoryStore as createRepositoryStoreWith } from "../secrets/index.ts";
import { tellMaskingFile } from "./masking-file-notices.ts";

// A company's masking rules, put together for the servers.

export {
  createPostgresMaskingPreviewTexts,
  createPostgresMaskingRuleStore,
  maskingRulesSection,
} from "../secrets/index.ts";

/** The company's masking rule file, its owners told as member notices. */
export const createPostgresMaskingRepositoryStore = (db: Database) =>
  createRepositoryStoreWith(db, tellMaskingFile);
