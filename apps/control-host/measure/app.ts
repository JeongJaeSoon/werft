// The api role's agent list on a database, wired as api/server.ts wires it.
// Slack is not asked: a read across sessions reads its cached member lists.
import type * as schema from "@werft-ai/db";
import {
  createPostgresAgentStore,
  createPostgresSessionFleet,
} from "@werft-ai/db";
import { createAgentService } from "@werft-ai/platform";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { registerAgentRoutes } from "../src/api/routes/agents/agents.ts";
import { testApiApp } from "../src/testing/api-app.ts";
import { TEST_RUNTIMES, testCatalog } from "../src/testing/catalog.ts";
import { wireAuthorization } from "../src/wiring/authorization.ts";

export const appOn = (db: NodePgDatabase<typeof schema>) =>
  testApiApp(db, ({ logger }) => {
    const { authorization } = wireAuthorization({
      db,
      apiUrl: "http://127.0.0.1:9",
      appStore: { find: async () => null } as never,
      secrets: (() => {
        throw new Error("no secret is read");
      }) as never,
      logger,
    });
    const agents = createAgentService({
      authorization,
      store: createPostgresAgentStore(db),
      catalog: testCatalog(),
      runtimes: TEST_RUNTIMES,
      fleet: createPostgresSessionFleet(db),
    });
    return {
      authorization,
      routes: (router) => registerAgentRoutes(router, agents),
    };
  }).app;
