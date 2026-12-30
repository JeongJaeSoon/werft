import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionLinkStore } from "../index.ts";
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

// The scope the release before reads of a session, spelled as it has it.
const scopeBefore = async (sessionId: string) => {
  const { rows } = await client.query<{ scope: string }>(
    `SELECT coalesce(s.handed_share_scope, (SELECT osh.scope FROM session_shares osh WHERE osh.session_id = s.id), 'workspace') AS scope
      FROM sessions s WHERE s.id = $1`,
    [sessionId],
  );
  return rows[0]?.scope;
};
// Whom it finds the session shared with, by the share row's own scope.
const namedBefore = async (sessionId: string) => {
  const { rows } = await client.query(
    `SELECT 1 FROM session_shares sh JOIN session_share_targets st ON st.session_id = sh.session_id
      WHERE sh.session_id = $1 AND sh.scope IN ('people', 'team')`,
    [sessionId],
  );
  return rows.length;
};
/** "Only me", as the release before writes it: without the kept choice. */
const onlyMeBefore = async (sessionId: string, by: string) => {
  await client.query(
    `UPDATE session_shares SET scope = 'private', revision = revision + 1,
      updated_by = $2, updated_at = clock_timestamp() WHERE session_id = $1`,
    [sessionId, by],
  );
  await client.query(
    "DELETE FROM session_share_targets WHERE session_id = $1",
    [sessionId],
  );
};

test("[보안] a kept choice is a shared session to the release before too, shown there to its starter alone, and to those chosen here", async () => {
  const scene = await chosenViewers(db);
  const { people, team, mine } = scene.sessions;
  await scene.turn("private_channel");
  // Chosen while the channel is private, and so kept the same way.
  await scene.share(people, "people", "other");
  await scene.share(people, "people", "picked");
  for (const [id, scope] of [
    [people, "people"],
    [team, "team"],
  ] as const) {
    // A turn there runs as a shared session's, never as its starter's own.
    expect(await scopeBefore(id)).toBe(scope);
    expect(await namedBefore(id)).toBe(0);
  }
  expect(await scopeBefore(mine)).toBe("private");
  const chosen = CHOSEN_VIEWERS_EXPECTED["public at first"];
  expect(await scene.seen()).toEqual(chosen as never);

  // Narrowed here, it is its starter's own to that release as well.
  await scene.share(team, "private");
  expect(await scopeBefore(team)).toBe("private");

  await scene.turn("public_channel");
  expect(await scopeBefore(people)).toBe("people");
  expect(await namedBefore(people)).toBe(1);
  const [row] = await db
    .select({ handed: schema.sessions.handedShareScope })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, people));
  expect(row?.handed).toBeNull();
});

test("[보안] a session the release before made its starter's alone stays so, whoever was chosen, and is opened to no one again", async () => {
  const scene = await chosenViewers(db);
  const { people, team } = scene.sessions;
  await scene.turn("private_channel");
  for (const id of [people, team]) {
    await onlyMeBefore(id, idOf(scene.callers.starter));
  }
  const alone = async () => {
    const seen = await scene.seen();
    expect([seen.people, seen.team]).toEqual([["starter"], ["starter"]]);
    for (const id of [people, team]) {
      expect((await scene.shares.get(scene.ws, id))?.scope).toBe("private");
      for (const scope of ["people", "team", "workspace"] as const) {
        expect((await scene.share(id, scope)).outcome).toBe("private_fixed");
      }
    }
  };
  await alone();
  for (const kind of ["public_channel", "private_channel"] as const) {
    await scene.turn(kind);
    await alone();
  }
});

test("[보안] a session linked late to a private channel's thread keeps the people chosen, behind the channel's door", async () => {
  const scene = await chosenViewers(db);
  const late = await scene.session(null);
  await scene.share(late, "people");
  const [link] = await db
    .update(schema.sessionLinks)
    .set({ sessionId: null })
    .where(eq(schema.sessionLinks.sessionId, late))
    .returning({ id: schema.sessionLinks.id });
  await scene.turn("private_channel");
  await createPostgresSessionLinkStore(db).attachSession(
    link?.id as string,
    late,
  );
  const who = async () => {
    const seen: string[] = [];
    for (const one of EVERYONE) {
      if (await scene.decides(one, "session.read", late)) seen.push(one);
    }
    return seen;
  };
  expect(await who()).toEqual(["starter", "picked"]);
  expect(await scopeBefore(late)).toBe("people");
  expect(await namedBefore(late)).toBe(0);
  scene.leavesChannel("picked");
  expect(await who()).toEqual(["starter"]);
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
  // Its own row says its share, whatever its share row is left at.
  await db.insert(schema.sessionShares).values({
    sessionId: following,
    ownerId: scene.ws,
    workspaceId: scene.ws,
    scope: "team",
  });
  // Who sees every session of the agent, and is not among those chosen.
  await scene.turn("private_channel");
  expect(await scopeBefore(following)).toBe("workspace");
  expect(await scene.decides("manager", "session.read", following)).toBe(false);
  await scene.share(people, "people", "manager");
  expect(await scene.decides("manager", "session.read", following)).toBe(true);
  scene.leavesChannel("manager");
  expect(await scene.decides("manager", "session.read", following)).toBe(false);
  await scene.turn("public_channel");
  expect((await scene.seen()).following).toEqual(["starter", "manager"]);
});
