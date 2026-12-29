import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  CHOSEN_VIEWERS_EXPECTED,
  chosenViewers,
  chosenViewersThroughTurns,
  EVERYONE,
} from "../testing/chosen-viewers.ts";
import { idOf } from "../testing/people.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client?.close());

test("[보안] the people or team chosen stay chosen as the channel turns private and public, and those in it alone see it while private", async () => {
  expect(await chosenViewersThroughTurns(db)).toEqual(
    CHOSEN_VIEWERS_EXPECTED as never,
  );
}, 60_000);

test("[보안] while the channel is private, who may see it changes only for a session viewers were chosen of, and never past the channel", async () => {
  const scene = await chosenViewers(db);
  const { people, team, following, mine } = scene.sessions;
  await scene.turn("private_channel");
  scene.leavesChannel("other");

  expect((await scene.share(people, "people", "manager")).outcome).toBe(
    "changed",
  );
  expect((await scene.seen()).people).toEqual(["starter", "manager"]);
  // Chosen, and not in the channel.
  await scene.share(people, "people", "other");
  expect((await scene.seen()).people).toEqual(["starter"]);
  scene.joinsChannel("other");
  expect((await scene.seen()).people).toEqual(["starter", "other"]);
  await scene.share(people, "team");
  expect((await scene.seen()).people).toEqual(["starter", "teammate"]);
  expect(await scene.shares.get(scene.ws, people)).toMatchObject({
    scope: "team",
    audience: "channel_members",
  });

  // It follows the channel again only once that is public.
  for (const id of [people, team]) {
    expect((await scene.share(id, "workspace")).outcome).toBe("channel_fixed");
  }
  for (const scope of ["people", "team", "private", "workspace"] as const) {
    expect((await scene.share(following, scope)).outcome).toBe("channel_fixed");
  }
  expect((await scene.share(mine, "people")).outcome).toBe("private_fixed");

  // Theirs alone from now on, as from any other share.
  await scene.share(team, "private");
  expect((await scene.seen()).team).toEqual(["starter"]);
  expect((await scene.share(team, "team")).outcome).toBe("private_fixed");

  await scene.turn("public_channel");
  const seen = await scene.seen();
  expect(seen.people).toEqual(["starter", "teammate"]);
  expect(seen.team).toEqual(["starter"]);
  expect((await scene.share(people, "workspace")).outcome).toBe("changed");
  expect((await scene.seen()).people).toEqual([...EVERYONE]);
});

test("[보안] the release before shows a kept share to its starter alone, whatever the channel becomes, and this one shows it to those chosen again", async () => {
  const scene = await chosenViewers(db);
  await scene.turn("private_channel");
  // Chosen while the channel is private, and so kept the same way.
  await scene.share(scene.sessions.people, "people", "other");
  await scene.share(scene.sessions.people, "people", "picked");
  const ids = [scene.sessions.people, scene.sessions.team];
  const rows = await db
    .select()
    .from(schema.sessionShares)
    .where(inArray(schema.sessionShares.sessionId, ids));
  // That release reads and writes the row without the column.
  await db
    .update(schema.sessionShares)
    .set({ chosenScope: null })
    .where(inArray(schema.sessionShares.sessionId, ids));
  for (const kind of [
    "private_channel",
    "public_channel",
    "private_channel",
  ] as const) {
    await scene.turn(kind);
    const seen = await scene.seen();
    expect([seen.people, seen.team]).toEqual([["starter"], ["starter"]]);
  }
  for (const { sessionId, chosenScope } of rows) {
    await db
      .update(schema.sessionShares)
      .set({ chosenScope })
      .where(eq(schema.sessionShares.sessionId, sessionId));
  }
  const chosen = CHOSEN_VIEWERS_EXPECTED["public at first"];
  expect(await scene.seen()).toEqual(chosen as never);
  await scene.turn("public_channel");
  expect(await scene.seen()).toEqual(chosen as never);
});

test("[보안] a session of the channel from before conversations is held to the channel with its choice, and its open streams are asked again", async () => {
  const scene = await chosenViewers(db);
  const old = await scene.session(null);
  await scene.share(old, "people");
  const woken: string[] = [];
  const stop = await client.listen("session_events", (id) => {
    woken.push(id);
  });
  await scene.turn("private_channel");
  await stop();
  expect(woken).toEqual(
    expect.arrayContaining([old, scene.sessions.people, scene.sessions.team]),
  );
  expect(await scene.decides("picked", "session.read", old)).toBe(true);
  scene.leavesChannel("picked");
  expect(await scene.decides("picked", "session.read", old)).toBe(false);
  expect(await scene.decides("manager", "session.read", old)).toBe(false);
});

test("[보안] whoever answers a request by the approver table alone does not open the session it is of", async () => {
  const scene = await chosenViewers(db);
  await scene.turn("private_channel");
  const sessionId = scene.sessions.people;
  const [turn] = await db
    .insert(schema.turns)
    .values({
      sessionId,
      sequence: 1,
      message: "go",
      status: "completed",
      requesterKind: "user",
      requesterId: idOf(scene.callers.starter),
    })
    .returning({ id: schema.turns.id });
  const requestId = randomUUID();
  await db.insert(schema.pendingRequests).values({
    requestId,
    sessionId,
    turnId: turn?.id as number,
    attemptId: randomUUID(),
    kind: "tool_permission",
    payload: {},
    inputHash: "h",
    parkedAt: new Date(),
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const asks = (action: "session.read" | "session.approve") =>
    scene.decides("manager", action, sessionId, requestId);
  expect(await asks("session.approve")).toBe(true);
  expect(await asks("session.read")).toBe(false);
  expect(await scene.decides("manager", "session.read", sessionId)).toBe(false);
});

test("[보안] work the session handed on opens to no one the session itself does not", async () => {
  const scene = await chosenViewers(db);
  const { people, following } = scene.sessions;
  await db
    .update(schema.sessions)
    .set({
      handedFromSessionId: people,
      handedByAgentId: scene.place.agentId,
      handedShareScope: "workspace",
    })
    .where(eq(schema.sessions.id, following));
  // Who sees every session of the agent, and is not among those chosen.
  await scene.turn("private_channel");
  expect(await scene.decides("manager", "session.read", following)).toBe(false);
  await scene.share(people, "people", "manager");
  expect(await scene.decides("manager", "session.read", following)).toBe(true);
  scene.leavesChannel("manager");
  expect(await scene.decides("manager", "session.read", following)).toBe(false);
  await scene.turn("public_channel");
  expect((await scene.seen()).following).toEqual(["starter", "manager"]);
});
