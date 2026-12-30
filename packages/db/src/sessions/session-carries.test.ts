import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PGlite } from "@electric-sql/pglite";
import type { AcceptSessionInput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, turns } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { idOf, newWorkspaceAdmin, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { markSession, SESSION_COLUMNS } from "../testing/session-marks.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
} from "../testing/sessions.ts";
import { fixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { CARRIED_COLUMNS } from "./session-state.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(async () => {
  await client.close();
});

const carryOn = (
  principal: AcceptSessionInput["principal"],
  agentReleaseId: string,
  carry: NonNullable<AcceptSessionInput["carry"]>,
  to: "person" | "team" = "person",
) =>
  createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    principal,
    agentReleaseId,
    carry,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    model: TEST_MODEL,
    repository: "none",
    message: "go on",
    ...(to === "person" && { shareScope: "private" as const }),
    limits: { storageLimitBytes: 1e15 },
  });

test("a session carried on has of its source's row what the definition says it copies, and neither it nor its worker anything else", async () => {
  const admin = await newWorkspaceAdmin(db);
  const agentReleaseId = await fixtureRelease(db, admin.ownerId);
  const source = await queuedSession(db, { principal: admin, agentReleaseId });
  // Who may read it, and what refuses it, is judged before it is carried on.
  const judged = [
    "id",
    "ownerId",
    "workspaceId",
    "agentReleaseId",
    "createdByUserId",
    "parentConversationId",
    "handedByAgentId",
    "handedFromSessionId",
    "handedShareScope",
    "preview",
    "adminStop",
    "executionRevokedAt",
    "sourceDeletedAt",
    "takeoverRequiredAt",
  ];
  await markSession(
    db,
    source,
    SESSION_COLUMNS.filter((name) => !judged.includes(name)),
  );
  await db
    .update(turns)
    .set({
      status: "completed",
      startedAt: new Date(),
      terminalReason: "marked-reason",
      resultJson: { result: "marked-result" },
    })
    .where(eq(turns.sessionId, source));

  const accepted = await carryOn(admin, agentReleaseId, {
    sessionId: source,
    turns: [
      {
        turn: 1,
        asked: "asked",
        askedBy: "Someone",
        answered: "answered",
        answerLost: false,
      },
    ],
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const id = accepted.response.session_id;

  const rowOf = async (sessionId: string) => {
    const [row] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (row === undefined) throw new Error("no row");
    return row as Record<string, unknown>;
  };
  const [from, opened] = [await rowOf(source), await rowOf(id)];
  expect(
    SESSION_COLUMNS.filter(
      (name) =>
        !judged.includes(name) &&
        from[name] !== null &&
        isDeepStrictEqual(opened[name], from[name]),
    ).sort(),
  ).toEqual([...CARRIED_COLUMNS].sort());
  for (const name of CARRIED_COLUMNS) delete opened[name];
  expect(JSON.stringify(opened)).not.toMatch(/marked-|7a7a7a7a-/);
  expect(opened.createdByUserId).toBe(idOf(admin));

  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const { claimed, worker } = await claimLaunch(db, gateway, id);
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  expect(input?.message).toContain('"text":"answered"');
  expect(JSON.stringify({ claimed, input })).not.toMatch(
    new RegExp(`marked-|7a7a7a7a-|${source}`),
  );
});

test("[보안] one that stays its person's is not carried on with the team, nor is what they carry on of it alone", async () => {
  const admin = await newWorkspaceAdmin(db);
  const agentReleaseId = await fixtureRelease(db, admin.ownerId);
  const said = async (sessionId: string) => {
    await db
      .update(turns)
      .set({ status: "completed", startedAt: new Date() })
      .where(eq(turns.sessionId, sessionId));
    return {
      sessionId,
      turns: [
        {
          turn: 1,
          asked: "asked",
          askedBy: "Someone",
          answered: "answered",
          answerLost: false,
        },
      ],
    };
  };
  const source = await queuedSession(db, {
    principal: admin,
    agentReleaseId,
    shareScope: "private",
    staysPrivate: true,
  });
  const carry = await said(source);
  const refused = { outcome: "carry_refused", reason: "stays_private" };
  expect(await carryOn(admin, agentReleaseId, carry, "team")).toEqual(
    refused as never,
  );
  const alone = await carryOn(admin, agentReleaseId, carry);
  if (alone.outcome !== "accepted") throw new Error(alone.outcome);
  expect(
    await carryOn(
      admin,
      agentReleaseId,
      await said(alone.response.session_id),
      "team",
    ),
  ).toEqual(refused as never);
});

test("one not there is not carried on, as one of another workspace, one they may not see and one cleaned up are not", async () => {
  const [admin, other] = [
    await newWorkspaceAdmin(db),
    await newWorkspaceAdmin(db),
  ];
  const theirs = await queuedSession(db, {
    principal: other,
    agentReleaseId: await fixtureRelease(db, other.ownerId),
  });
  const agentReleaseId = await fixtureRelease(db, admin.ownerId);
  const unseen = await queuedSession(db, {
    principal: await person(db, admin.ownerId, "owner"),
    agentReleaseId,
    shareScope: "private",
  });
  const cleaned = await queuedSession(db, { principal: admin, agentReleaseId });
  await seedSessionCleanup(db, {
    sessionId: cleaned,
    workspaceId: admin.ownerId,
    state: "deleted",
  });
  for (const sessionId of [theirs, unseen, cleaned, randomUUID()]) {
    expect(
      await carryOn(admin, agentReleaseId, { sessionId, turns: [] }),
    ).toEqual({ outcome: "carry_refused", reason: "not_found" });
  }
});
