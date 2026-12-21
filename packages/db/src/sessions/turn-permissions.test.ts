import { expect, test } from "bun:test";
import { emptyPermissionPolicy } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPermissionStore } from "../access-control/permission-store.ts";
import * as schema from "../schema.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { acting, idOf, joinTeam, person } from "../testing/people.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import { fixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";

test.each(["submission permission", "session share"])(
  "revoking the first requester's %s after claim cancels only that queued turn and hands out the next person's input",
  async (revoked) => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema });
      const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
      const workspaceId = crypto.randomUUID();
      await db
        .insert(schema.workspaces)
        .values({ id: workspaceId, slug: "test", name: "Test" });
      const admin = await person(db, workspaceId, "admin");
      const first = await person(db, workspaceId, "member");
      const second = await person(db, workspaceId, "member");
      const teamId = await fixtureTeam(db, workspaceId);
      for (const caller of [first, second])
        await joinTeam(db, admin, teamId, caller);
      const sessionId = await queuedSession(db, {
        principal: first,
        agentReleaseId: await fixtureRelease(db, workspaceId),
      });
      await sendInput(db, second, sessionId, "second input");
      const { worker } = await claimLaunch(db, gateway, sessionId);
      if (revoked === "session share") {
        await db
          .update(schema.sessions)
          .set({ createdByUserId: idOf(second) })
          .where(eq(schema.sessions.id, sessionId));
        await db
          .insert(schema.sessionShares)
          .values({
            sessionId,
            ownerId: first.ownerId,
            workspaceId,
            scope: "people",
          })
          .onConflictDoUpdate({
            target: schema.sessionShares.sessionId,
            set: { scope: "people" },
          });
      } else {
        await createPostgresPermissionStore(db).replace(acting(admin), {
          revision: 0,
          policy: {
            ...emptyPermissionPolicy(workspaceId),
            assignments: [
              {
                target: { kind: "user", id: idOf(first) },
                roles: [],
                groups: [],
                permissions: [{ action: "session.submit", effect: "deny" }],
              },
            ],
          },
        });
      }
      const next = () => gateway.nextInput(worker.principal, worker.scope);
      expect((await next()).input).toBeNull();
      const { turns, queueMessages, receipts } = schema;
      expect(
        await db
          .select({
            status: turns.status,
            reason: turns.terminalReason,
            started: turns.startedAt,
          })
          .from(turns)
          .where(eq(turns.sessionId, sessionId))
          .orderBy(asc(turns.sequence)),
      ).toEqual([
        { status: "cancelled", reason: "permission_revoked", started: null },
        { status: "queued", reason: null, started: null },
      ]);
      expect(
        await db
          .select()
          .from(queueMessages)
          .where(eq(queueMessages.sessionId, sessionId)),
      ).toHaveLength(1);
      expect(
        await db
          .select({ error: receipts.error })
          .from(receipts)
          .where(eq(receipts.status, "failed")),
      ).toMatchObject([{ error: { code: "FORBIDDEN" } }]);
      expect((await next()).input).toMatchObject({
        turn_id: "2",
        message: "second input",
      });
    } finally {
      await client.close();
    }
  },
  60000,
);
