// Test fixtures only: the authorization policy on the database's own readers.
import { createAuthorizationPolicy } from "@werft-ai/platform";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { createPostgresSessionShareStore } from "../access-control/session-shares.ts";
import type { Database } from "../queries.ts";

/** The policy as the control host composes it: it judges stored people. */
export const databasePolicy = (
  db: Database,
  deps: Parameters<typeof createAuthorizationPolicy>[0] = {},
) =>
  createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    sessions: createPostgresSessionShareStore(db),
    ...deps,
  });
