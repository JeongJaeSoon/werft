import type { SecretBox } from "@werft-ai/platform";
import {
  type AccessEndsParts,
  createPostgresLoginDirectoryAdminStore as createAdminStoreWith,
  createPostgresAccessEnds,
  createPostgresLoginDirectoryStore,
  providerSecrets,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  insertSystemReceipt,
  secretOwnerWorkspace,
} from "../sessions/index.ts";
import { hasDepartedLeftovers } from "./departed-asks.ts";
import {
  tellOwnersOfAccess,
  tellOwnersOfBreak,
  tellOwnersOfHeldAddress,
  tellOwnersOfUnmatched,
} from "./member-access-notices.ts";
import { hearAccounts, recordAccountStates } from "./slack-account-states.ts";

/** The stores that end access as a manager's button does, with nobody pressing it. */
export function accessEndsStores(
  surface: AccessEndsParts["surface"],
  onAccessCut: AccessEndsParts["onAccessCut"],
) {
  const parts = {
    surface,
    onAccessCut,
    writeReceipt: insertSystemReceipt,
    tellOwners: tellOwnersOfAccess,
    hearAccounts,
    recordAccountStates,
    hasLeftovers: hasDepartedLeftovers,
  };
  return {
    createPostgresAccessEnds: (db: Database) =>
      createPostgresAccessEnds(db, parts),
    createPostgresLoginDirectoryStore: (db: Database, box: SecretBox) =>
      createPostgresLoginDirectoryStore(db, providerSecrets(db, box), {
        ...parts,
        ownerWorkspace: secretOwnerWorkspace,
        tellOwnersOfUnmatched,
        tellOwnersOfHeldAddress,
        tellOwnersOfBreak,
      }),
  };
}

export const createPostgresLoginDirectoryAdminStore = (
  db: Database,
  box: SecretBox,
) => createAdminStoreWith(db, providerSecrets(db, box));
