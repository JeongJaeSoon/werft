import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  createApiKeyResponseSchema,
  type SessionScope,
} from "@werft-ai/contracts";
import {
  createDatabaseIdentityReader,
  createPostgresWorkspaceKeyStore,
  type Database,
} from "@werft-ai/db";
import { StructuredLogger } from "@werft-ai/observability";
import {
  createApiKeyService,
  createAuthorizationPolicy,
} from "@werft-ai/platform";
import { createApiApp } from "../api/app.ts";
import {
  DatabaseApiKeyStore,
  generateApiKey,
  hashApiKey,
} from "../api/keys.ts";
import { registerApiKeyRoutes } from "../api/routes/access-control/api-keys.ts";
import { fakeWebSessions } from "./web-session.ts";

/**
 * A personal key made as its owner makes it: POST /v1/api-keys under a web
 * session of `userId`. The role held in the database decides the scopes.
 */
export async function issuePersonalKey(
  db: Database,
  {
    workspaceId,
    userId,
    scopes,
  }: { workspaceId: string; userId: string; scopes: readonly SessionScope[] },
): Promise<{ keyId: string; plaintext: string }> {
  const web = fakeWebSessions(workspaceId);
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
  });
  const service = createApiKeyService({
    authorization,
    store: createPostgresWorkspaceKeyStore(db),
    mint: () => {
      const secret = generateApiKey();
      return { secret, hash: hashApiKey(secret) };
    },
  });
  const app = createApiApp({
    logger: new StructuredLogger({ sinks: [] }),
    keyStore: new DatabaseApiKeyStore(db),
    identity: web.identity,
    authorization,
    registerRoutes: (router) => registerApiKeyRoutes(router, service),
  });
  const response = await app.request("/v1/api-keys", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: web.cookieFor("member", { userId }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    },
    body: JSON.stringify({ kind: "personal", scopes }),
  });
  if (response.status !== 201) {
    throw new Error(`no key: ${response.status} ${await response.text()}`);
  }
  const made = createApiKeyResponseSchema.parse(await response.json());
  return { keyId: made.key.id, plaintext: made.secret };
}
