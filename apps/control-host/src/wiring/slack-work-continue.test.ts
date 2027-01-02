// [Continue] under the line of work paused for heavy token use, as the policy
// and the session service of an install decide it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionShareScope } from "@werft-ai/contracts";
import {
  createPostgresSessionShareStore,
  type Database,
  sessions,
  slackOutbox,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { fixtureSessionThread } from "@werft-ai/db/testing/session-thread";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { handoffWorld } from "../testing/handoffs.ts";
import { slackPausedWorkContinuer } from "./slack-work-continue.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const LINE = { channelId: "C1", messageTs: "200.1" };

/** Paused work of `asker`'s with its line in a thread, and who may see it. */
async function pausedWork(
  scope: Exclude<SessionShareScope, "private_channel">,
) {
  const world = await handoffWorld(db);
  const { workspaceId, asker, giver, giverSessionId: sessionId } = world;
  const other = await person(db, workspaceId, "member");
  if (scope === "people") {
    // Handed a team's memory that is not theirs to read, they only view it.
    const teamId = await fixtureTeam(db, workspaceId);
    const [folder] = await db
      .insert(schema.memoryFolders)
      .values({
        workspaceId,
        agentId: giver.agentId,
        kind: "team",
        key: `team:${teamId}`,
        teamId,
      })
      .returning({ id: schema.memoryFolders.id });
    await db
      .update(schema.turns)
      .set({ memoryFolderIds: [folder?.id as string] })
      .where(eq(schema.turns.sessionId, sessionId));
  } else {
    await joinFixtureTeam(db, workspaceId, idOf(other), "member");
  }
  await createPostgresSessionShareStore(db).set({
    principal: asker,
    ownerId: workspaceId,
    workspaceId,
    sessionId,
    scope,
    userIds: scope === "people" ? [idOf(other)] : [],
    teamIds: [],
    updatedBy: idOf(asker),
    receiptId: randomUUID(),
  });
  await db
    .update(sessions)
    .set({
      admissionState: "paused",
      checkpointRevision: 1,
      pauseReason: "heavy_token_use",
      unmetered: true,
      providerTokens: 10_000_000,
      tokenPauseBase: 10_000_000,
    })
    .where(eq(sessions.id, sessionId));
  const { linkId } = await fixtureSessionThread(db, sessionId);
  const [app] = await db
    .select({
      slackAppId: schema.slackApps.id,
      installationId: schema.slackInstallations.id,
    })
    .from(schema.slackApps)
    .innerJoin(
      schema.slackInstallations,
      eq(schema.slackInstallations.appId, schema.slackApps.appId),
    )
    .where(eq(schema.slackApps.agentId, giver.agentId));
  if (app === undefined) throw new Error("the agent has no app");
  await db.insert(slackOutbox).values({
    id: randomUUID(),
    workspaceId,
    agentId: giver.agentId,
    ...app,
    sessionId,
    sessionLinkId: linkId,
    kind: "failure_notice",
    channelId: LINE.channelId,
    threadTs: "100.1",
    body: { text: "Paused", tells: "workPausedHeavyTokenUse", locale: "en" },
    dedupeKey: `paused:${sessionId}`,
    status: "sent",
    slackTs: LINE.messageTs,
  });
  const goOn = slackPausedWorkContinuer(db, world.sessions);
  return {
    asker,
    other,
    press: (caller: Caller, slackUserId: string) =>
      goOn(caller, { ...LINE, sessionId, slackUserId }),
    async now() {
      const [session] = await db
        .select({ admission: sessions.admissionState })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const [line] = await db
        .select({ body: slackOutbox.body })
        .from(slackOutbox)
        .where(eq(slackOutbox.dedupeKey, `paused:${sessionId}`));
      return [session?.admission, line?.body.over];
    },
  };
}

test("work of a thread everyone may write to goes on for whoever presses first, once, and its line names them", async () => {
  const work = await pausedWork("workspace");
  expect(await work.press(work.other, "U0OTHER")).toBe("continued");
  const gone = ["resuming", "<@U0OTHER> pressed Continue."];
  expect(await work.now()).toEqual(gone);
  expect(await work.press(work.asker, "U0ASKER")).toBe("went_on");
  expect(await work.now()).toEqual(gone);
});

test("two presses at once have it go on once", async () => {
  const work = await pausedWork("workspace");
  const went = await Promise.all([
    work.press(work.asker, "U0ASKER"),
    work.press(work.asker, "U0ASKER"),
  ]);
  expect(went.sort()).toEqual(["continued", "went_on"]);
});

test.each([
  ["their own, as a direct message's is", "private", "NOT_FOUND"],
  ["shown to them to read", "people", "FORBIDDEN"],
] as const)(
  "work %s goes on for its person, and for nobody else",
  async (_, scope, code) => {
    const work = await pausedWork(scope);
    await expect(work.press(work.other, "U0OTHER")).rejects.toMatchObject({
      code,
    });
    expect(await work.now()).toEqual(["paused", undefined]);
    expect(await work.press(work.asker, "U0ASKER")).toBe("continued");
  },
);
