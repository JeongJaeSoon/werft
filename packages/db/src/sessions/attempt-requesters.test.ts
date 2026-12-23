import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { causeOfTurn } from "../github/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { surfaceBindings, turns } from "../schema.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { attemptRequestersOf } from "./attempt-requesters.ts";

// Who asked for the turns an attempt has run: every turn of it, not the
// last, and the turn a call lands in beside them.

let client: PGlite;
let db: Database;
let world: RoutineWorld;
const attempt = randomUUID();

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
}, 60_000);

afterEach(() => client.close());

const slackAuth = (kind?: string) => ({
  method: "slack_link",
  installation_id: randomUUID(),
  linked_account_id: randomUUID(),
  linked_account_revision: 1,
  ...(kind === undefined ? {} : { slack_user_kind: kind }),
});
const person = (kind?: string) => ({
  requesterKind: "user",
  requesterId: randomUUID(),
  requesterAuth: slackAuth(kind),
});
const agentsOwn = () => ({
  requesterKind: "agent",
  requesterId: world.agentId,
  requesterAuth: null,
});
/** A turn a wait woke, carrying on the request of `root`. */
const woken = (root: ReturnType<typeof person>) => ({
  ...agentsOwn(),
  requesterAuth: {
    method: "wait",
    wait_id: randomUUID(),
    root: {
      requester_kind: root.requesterKind,
      requester_id: root.requesterId,
      requester_auth: root.requesterAuth,
      via: [],
    },
  },
});

async function turn(
  sequence: number,
  set: Partial<typeof turns.$inferInsert>,
): Promise<void> {
  const values = {
    status: "completed",
    attemptId: attempt,
    startedAt: new Date(),
    ...set,
  };
  await db
    .insert(turns)
    .values({
      sessionId: world.sessionId,
      sequence,
      message: `turn ${sequence}`,
      ...values,
    })
    .onConflictDoUpdate({
      target: [turns.sessionId, turns.sequence],
      set: values,
    });
}
const queued = { status: "queued", attemptId: null, startedAt: null };
const read = (attemptId = attempt) =>
  attemptRequestersOf(db, { sessionId: world.sessionId, attemptId });

describe("who asked for the turns an attempt has run", () => {
  test("one turn of a guest, another organization's person or one not kept counts until the attempt ends, whoever asks next", async () => {
    for (const [kind, asRead] of [
      ["guest", "guest"],
      ["external", "external"],
      [undefined, "unknown"],
    ] as const) {
      await turn(1, { status: "running", ...person(kind) });
      expect(await read()).toEqual({
        turnId: "1",
        requesterSlackKind: asRead,
        attemptRequesters: "outside",
      });
      await turn(1, person(kind));
      expect(await read()).toEqual({
        turnId: null,
        requesterSlackKind: null,
        attemptRequesters: "outside",
      });
      await turn(2, { status: "running", ...person("member") });
      expect(await read()).toEqual({
        turnId: "2",
        requesterSlackKind: "member",
        attemptRequesters: "outside",
      });
      await turn(2, person("member"));
      await turn(3, person("member"));
      expect((await read()).attemptRequesters).toBe("outside");
    }
  });

  test("members' turns alone are the workspace's own, in a turn and between; another attempt's turns do not count", async () => {
    await turn(1, { attemptId: randomUUID(), ...person("guest") });
    await turn(2, { status: "running", ...person("member") });
    expect(await read()).toEqual({
      turnId: "2",
      requesterSlackKind: "member",
      attemptRequesters: "inside",
    });
    await turn(2, person("member"));
    expect(await read()).toEqual({
      turnId: null,
      requesterSlackKind: null,
      attemptRequesters: "inside",
    });
  });

  test("a web, API key or routine turn is the workspace's own", async () => {
    for (const requesterKind of ["user", "api_key", "routine"]) {
      await turn(1, { requesterKind, requesterId: randomUUID() });
      expect((await read()).attemptRequesters).toBe("inside");
    }
  });

  test("an attempt that ran no turn has nobody asking yet, with a turn queued or another attempt's behind it", async () => {
    await turn(1, { attemptId: randomUUID(), ...person("guest") });
    await turn(2, { ...queued, ...person("guest") });
    expect(await read()).toEqual({
      turnId: null,
      requesterSlackKind: null,
      attemptRequesters: "none",
    });
  });

  test("a queued turn has not run: who asks it does not count yet", async () => {
    await turn(1, person("member"));
    await turn(2, { ...queued, ...person("guest") });
    expect((await read()).attemptRequesters).toBe("inside");
  });

  test("another session's turns do not count", async () => {
    await turn(1, person("guest"));
    expect(
      await attemptRequestersOf(db, {
        sessionId: randomUUID(),
        attemptId: attempt,
      }),
    ).toMatchObject({ attemptRequesters: "none" });
  });
});

describe("the agent's own turn", () => {
  test("counts as the input it carries on, of an earlier attempt too, as the cause a receipt names", async () => {
    const before = randomUUID();
    for (const [kind, expected] of [
      ["guest", "outside"],
      ["member", "inside"],
    ] as const) {
      await turn(1, { attemptId: before, ...person("member") });
      await turn(2, { attemptId: before, ...person(kind) });
      await turn(3, { attemptId: before, ...agentsOwn() });
      await turn(4, { status: "running", ...agentsOwn() });
      expect(await read()).toEqual({
        turnId: "4",
        requesterSlackKind: null,
        attemptRequesters: expected,
      });
      const cause = await causeOfTurn(db, {
        sessionId: world.sessionId,
        turn: { sequence: 4 },
      });
      expect(cause?.sequence).toBe(2);
    }
  });

  test("a guest's input before the one it carries on does not count", async () => {
    await turn(1, { attemptId: randomUUID(), ...person("guest") });
    await turn(2, { attemptId: randomUUID(), ...person("member") });
    await turn(3, agentsOwn());
    expect((await read()).attemptRequesters).toBe("inside");
  });

  test("woken by a wait, it is asked for by whoever armed the wait, not by the input before it", async () => {
    await turn(1, { attemptId: randomUUID(), ...person("guest") });
    await turn(2, woken(person("member")));
    expect((await read()).attemptRequesters).toBe("inside");
    await turn(1, { attemptId: randomUUID(), ...person("member") });
    await turn(2, woken(person("guest")));
    expect((await read()).attemptRequesters).toBe("outside");
  });
});

test("the place a session answers in reads alike in a turn and after it ended", async () => {
  const place = () =>
    slackSessionPlaceParticipation.place(db, {
      sessionId: world.sessionId,
      agentId: world.agentId,
      parentConversationId: null,
    });
  const both = async (set: Partial<typeof surfaceBindings.$inferInsert>) => {
    await db
      .update(surfaceBindings)
      .set(set)
      .where(eq(surfaceBindings.agentId, world.agentId));
    await turn(1, { status: "running", ...person("member") });
    const during = await place();
    await turn(1, person("member"));
    return [during, await place()];
  };
  expect(
    await both({ externalShared: false, externalSharedAt: new Date() }),
  ).toEqual(["internal", "internal"]);
  expect(
    await both({ externalShared: true, externalSharedAt: new Date() }),
  ).toEqual(["external", "external"]);
});
