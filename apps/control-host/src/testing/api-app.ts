import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE } from "@werft-ai/contracts";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  DatabaseIdentityStore,
} from "@werft-ai/db";
import type * as schema from "@werft-ai/db/schema";
import {
  type LogSink,
  MemoryLogSink,
  StructuredLogger,
} from "@werft-ai/observability";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { createApiApp } from "../api/app.ts";
import { DatabaseApiKeyStore } from "../api/keys.ts";
import { PasswordChecks } from "../api/password-checks.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "../api/routes/access-control/auth.ts";
import { testCatalog } from "./catalog.ts";

type AppOptions = NonNullable<Parameters<typeof createApiApp>[0]>;
type Router = Parameters<NonNullable<AppOptions["registerRoutes"]>>[0];

export interface TestApiDeps {
  db: NodePgDatabase<typeof schema>;
  identity: DatabaseIdentityStore;
  logger: StructuredLogger;
}

/**
 * An API app on `db` with the sign-in routes mounted. `wire` builds the rest
 * from the database: `authorization` reaches the app only when it is returned.
 * The caller opens `db`, so this is not another place that opens a database.
 */
export function testApiApp(
  db: NodePgDatabase<typeof schema>,
  wire: (deps: TestApiDeps) => {
    routes: (router: Router) => void;
    authorization?: NonNullable<AppOptions["authorization"]>;
    keyStore?: NonNullable<AppOptions["keyStore"]>;
    passwords?: PasswordChecks;
  },
  sink: LogSink = new MemoryLogSink(),
) {
  const identity = new DatabaseIdentityStore(db);
  const logger = new StructuredLogger({ sinks: [sink] });
  const {
    routes,
    passwords = new PasswordChecks(),
    keyStore = new DatabaseApiKeyStore(db),
    ...options
  } = wire({ db, identity, logger });
  const auth = { identity, passwords, logger };
  const app = createApiApp({
    ...options,
    logger,
    keyStore,
    identity,
    registerPublicRoutes: (router) => registerPublicAuthRoutes(router, auth),
    registerRoutes: (router) => {
      registerAuthRoutes(router, auth);
      routes(router);
    },
  });
  const send = async (
    method: string,
    path: string,
    headers: HeadersInit,
    body?: unknown,
  ): Promise<Response> =>
    app.request(path, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { app, identity, logger, send };
}

export type TestApiSend = ReturnType<typeof testApiApp>["send"];

export const asCookie = (cookie: string) => ({
  Cookie: cookie,
  [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
});

export const bearer = (secret: string) => ({
  Authorization: `Bearer ${secret}`,
});

/** What a session service takes besides the policy, catalog and releases. */
export const sessionDeps = (db: NodePgDatabase<typeof schema>) => ({
  place: { observe: async () => {} },
  limits: {
    storageLimitBytes: 1e15,
    sessionCostLimitUsd: 1_000,
    sessionTokenLimit: null,
  },
  inputs: createPostgresSessionUnitOfWork(db),
  controls: createPostgresSessionControl(db),
  reader: createPostgresSessionReader(db),
});

export const SAMPLE_REPOSITORIES = {
  "sample-app": {
    url: "https://example.invalid/app.git",
    branch: "main",
    auth: { kind: "github_app", registered: true } as const,
  },
};

export const LITELLM_PROVIDER = {
  kind: "litellm",
  endpoint: "https://litellm.invalid",
  auth: {
    kind: "api_key",
    value: "catalog-provider-key",
    ref: { stored: "connection:test-connection" },
  },
} as const;

export const litellmCatalog = () =>
  testCatalog({
    provider: LITELLM_PROVIDER,
    repositories: SAMPLE_REPOSITORIES,
  });

export const REVIEWER_CARD = {
  role: "리뷰어",
  instructions: "변경을 읽고 위험을 요약한다.",
  language: "ko" as const,
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
  rules: [],
};
