import { describe, expect, test } from "bun:test";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  MASKED_HEADER_NAME,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAuditLogReader,
  createPostgresDecisionLog,
  createPostgresWorkspaceEmergencyStopStore,
  createPostgresWorkspaceKeyStore,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createApiKeyService,
  createAuditLogService,
  createAuthorizationPolicy,
  createWorkspaceEmergencyStopService,
  viewerFor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { issuePersonalKey } from "../testing/personal-key.ts";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp } from "./app.ts";
import { generateApiKey, hashApiKey } from "./keys.ts";
import { registerApiKeyRoutes } from "./routes/access-control/api-keys.ts";
import { registerAuditLogRoutes } from "./routes/access-control/audit-log.ts";
import { registerWorkspaceEmergencyStopRoutes } from "./routes/access-control/workspace-emergency-stop.ts";

describe("a key pasted into a reason, over the real stores", () => {
  test("is in no table, audit list, export or log", async () => {
    const pasted = generateApiKey();
    const pool = await migratedPGlite();
    try {
      const db = drizzle(pool, { schema }) as unknown as schema.Database;
      const workspaceId = crypto.randomUUID();
      await db
        .insert(workspaces)
        .values({ id: workspaceId, slug: "written", name: "Written" });
      const person = async (role: "admin" | "member") => {
        const id = crypto.randomUUID();
        await db.insert(users).values({
          id,
          email: `${id}@example.invalid`,
          displayName: role,
        });
        await db.insert(memberships).values({ workspaceId, userId: id, role });
        return id;
      };
      const admin = await person("admin");
      const member = await person("member");
      const { keyId } = await issuePersonalKey(db, {
        workspaceId,
        userId: member,
        scopes: ["sessions:read"],
      });

      const authorization = createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      });
      const web = fakeWebSessions(workspaceId);
      const sink = new MemoryLogSink();
      const app = createApiApp({
        identity: web.identity,
        authorization,
        logger: new StructuredLogger({ sinks: [sink] }),
        registerRoutes: (router) => {
          registerApiKeyRoutes(
            router,
            createApiKeyService({
              authorization,
              store: createPostgresWorkspaceKeyStore(db),
              mint: () => {
                const secret = generateApiKey();
                return { secret, hash: hashApiKey(secret) };
              },
            }),
          );
          registerWorkspaceEmergencyStopRoutes(router, {
            service: createWorkspaceEmergencyStopService({
              authorization,
              store: createPostgresWorkspaceEmergencyStopStore(db),
            }),
          });
          registerAuditLogRoutes(
            router,
            createAuditLogService({
              authorization,
              reader: createPostgresAuditLogReader(db),
              viewerFor,
            }),
          );
        },
      });
      const headers = {
        "Content-Type": "application/json",
        Cookie: web.cookieFor("admin", { userId: admin }),
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      };

      for (const path of [
        `/v1/members/${member}/api-keys/${keyId}/revoke`,
        `/v1/workspaces/${workspaceId}/emergency-stop`,
      ]) {
        const response = await app.request(path, {
          method: "POST",
          headers,
          body: JSON.stringify({ reason: `leaked ${pasted}` }),
        });
        expect(response.status).toBe(200);
        expect(response.headers.get(MASKED_HEADER_NAME)).toBe("true");
        expect(await response.text()).not.toContain(pasted);
      }

      for (const accept of ["application/json", "application/x-ndjson"]) {
        const response = await app.request("/v1/audit/events", {
          headers: { ...headers, Accept: accept },
        });
        expect(response.status).toBe(200);
        const text = await response.text();
        expect(text).toContain("leaked [REDACTED]");
        expect(text).not.toContain(pasted);
      }

      // Every row of every table, whatever the column.
      const tables = await pool.query<{ name: string }>(
        `select format('%I.%I', schemaname, tablename) as name from pg_tables
          where schemaname not in ('pg_catalog', 'information_schema')`,
      );
      const rowsHolding = async (needle: string) => {
        const holding: string[] = [];
        for (const { name } of tables.rows) {
          const found = await pool.query(
            `select 1 from ${name} r where position($1 in r::text) > 0 limit 1`,
            [needle],
          );
          if (found.rows.length > 0) holding.push(name);
        }
        return holding;
      };
      // The reason was stored, so the scan reads the columns it is in.
      expect(await rowsHolding("leaked [REDACTED]")).not.toEqual([]);
      expect(await rowsHolding(pasted)).toEqual([]);
      expect(JSON.stringify(sink.records)).not.toContain(pasted);
    } finally {
      await pool.close();
    }
  });
});
