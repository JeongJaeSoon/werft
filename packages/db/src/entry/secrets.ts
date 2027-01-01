import type { SecretBox } from "@werft-ai/platform";
import {
  firstInstallationRowNeitherOpensWith,
  rewrapInstallationMasterKeyWith,
} from "../conversations/master-key-rewrap.ts";
import type { Database } from "../queries.ts";
import { egressCaKeyRewrap } from "../sessions/egress-ca.ts";

export * from "../secrets/key-custody.ts";
export type { MasterKeyRewrap } from "../secrets/master-key-rewrap.ts";
export { createPostgresSecretStore } from "../secrets/secret-values.ts";
export { createPostgresMcpTokenRevocationStore } from "../secrets/token-revocations.ts";

/**
 * Every table with something sealed, the authorities' keys opened and
 * sealed in their store alone. Put together here: the sessions index does
 * not load the store, which access-control loads it through.
 */
export const rewrapInstallationMasterKey = (
  db: Database,
  from: SecretBox,
  to: SecretBox,
) => rewrapInstallationMasterKeyWith(db, from, to, egressCaKeyRewrap);

export const firstInstallationRowNeitherOpens = (
  db: Database,
  from: SecretBox,
  to: SecretBox,
) => firstInstallationRowNeitherOpensWith(db, from, to, egressCaKeyRewrap);
