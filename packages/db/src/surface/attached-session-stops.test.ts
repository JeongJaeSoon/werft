import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseAgentId,
  parseSessionId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { insertAccountNeed } from "../extensions/index.ts";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  STOP_REACHES,
  type StoppableThread,
  type StopReachName,
  stoppableThread,
} from "../testing/emergency-stops.ts";
import { idOf, person } from "../testing/people.ts";
import { partitionedSession } from "../testing/sessions.ts";
import { emergencyStopHolds } from "./emergency-stop-hold.ts";
import { unpostedAttachedTurns } from "./silent-attached-turns.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresThreadPersonalSessionStore } from "./thread-personal-sessions.ts";
import { threadPostsParticipation } from "./thread-post-words.ts";

// A person's own session attached to a channel's thread is the channel's work
// under an emergency stop: it is stopped with it, and what its person was
// still to be told or asked in that thread is not said once the stop is over.

let client: PGlite;
let db: Database;
let place: StoppableThread;
let requester: string;
let sessionId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  place = await stoppableThread(db);
  requester = idOf(await person(db, place.workspaceId, "member"));
  await db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId: place.workspaceId,
    userId: requester,
    provider: "slack",
    externalTenant: "T1",
    externalUserId: "U0MINJI",
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  await db.delete(schema.slackOutbox);
  await db.delete(schema.threadPersonalSessions);
  sessionId = await attachedTo(place.channelId);
});

/** A session of the person's own with the thread's agent, as the web opens it. */
async function onWeb(): Promise<string> {
  const [of] = await db
    .select({ release: schema.sessions.agentReleaseId })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, place.sessionId));
  const id = await partitionedSession(db, `own-${randomUUID()}`, {
    principal: { ownerId: place.workspaceId },
    agentReleaseId: of?.release as string,
  });
  await db
    .update(schema.sessions)
    .set({ workspaceId: place.workspaceId })
    .where(eq(schema.sessions.id, id));
  await turnIs(id, "running");
  return id;
}

/** One the person opened in a direct message with the agent. */
async function inDm(): Promise<string> {
  const id = await onWeb();
  const [link] = await db
    .select()
    .from(schema.sessionLinks)
    .where(eq(schema.sessionLinks.id, place.linkId));
  if (!link) throw new Error("no link");
  const surfaceBindingId = randomUUID();
  await db.insert(schema.surfaceBindings).values({
    id: surfaceBindingId,
    workspaceId: place.workspaceId,
    agentId: place.agentId,
    surface: "slack",
    installationId: place.installationId,
    externalSurfaceId: null,
    surfaceKind: "dm",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  await db.insert(schema.sessionLinks).values({
    ...link,
    id: randomUUID(),
    sessionId: id,
    surfaceBindingId,
    surfaceRef: `slack:T1:D0MINJI:${id}`,
    channelId: "D0MINJI",
  });
  return id;
}

/** One attached to a thread of the channel. */
async function attachedTo(channelId: string): Promise<string> {
  const id = await onWeb();
  await createPostgresThreadPersonalSessionStore(db).attach({
    sessionId: parseSessionId(id),
    workspaceId: parseWorkspaceId(place.workspaceId),
    agentId: parseAgentId(place.agentId),
    installationId: place.installationId,
    channelId,
    threadTs: "100.1",
    requesterUserId: parseUserId(requester),
    postMode: "allow",
  });
  return id;
}

const turnIs = (id: string, status: string) =>
  client.query(
    `UPDATE turns SET status = $2,
       ended_at = CASE WHEN $2 = 'running' THEN NULL ELSE now() END,
       slack_message = '{"team_id":"T1","channel_id":"C1","ts":"100.2"}'
     WHERE session_id = $1`,
    [id, status],
  );

async function under(reach: StopReachName, during: () => Promise<void>) {
  await place.stop(reach);
  try {
    await during();
  } finally {
    await place.turnOn(reach);
  }
}

/** What the session's person is still to be told, a while on. */
async function untold() {
  await client.query(
    "UPDATE turns SET ended_at = ended_at - interval '2 minutes' WHERE session_id = $1",
    [sessionId],
  );
  return (await unpostedAttachedTurns(db, 10)).map(({ stand }) => stand);
}

/** What the console reads. */
const reader = () => createPostgresSessionReader(db);

const statusOf = async (id: string) =>
  (await db.select().from(schema.turns).where(eq(schema.turns.sessionId, id)))
    .map(({ status }) => status)
    .join();

/** Its post to the thread, as `ended` says it ended. */
const threadPost = (ended: { status: "failed"; errorCode: string } | object) =>
  place.post("thread_post", {
    sessionId,
    threadTs: "100.1",
    sourcesTurn: 1,
    ...ended,
  });

test("a stop of the channel stops it, and the person's own sessions of another channel, a direct message and the web go on", async () => {
  const others = {
    channel: await attachedTo("C0OTHER"),
    dm: await inDm(),
    web: await onWeb(),
  };
  await under("channel", async () => {
    expect(await statusOf(sessionId)).not.toBe("running");
    expect(await emergencyStopHolds(db, sessionId)).toBe(true);
    for (const [from, id] of Object.entries(others)) {
      expect([
        from,
        await statusOf(id),
        await emergencyStopHolds(db, id),
      ]).toEqual([from, "running", false]);
    }
  });
  expect(await emergencyStopHolds(db, sessionId)).toBe(false);
});

test("its detail names the channel whose stop holds it, while it does", async () => {
  const web = await onWeb();
  const placeOf = async (id: string) => {
    const detail = await reader().getSession(
      place.workspaceId as never,
      parseSessionId(id),
    );
    return [
      detail?.emergency_stop_binding_id,
      detail?.stoppedPlace,
      detail?.emergency_stop_channel_only,
    ];
  };
  const its = [
    place.bindingId,
    { agentId: place.agentId, channelId: place.channelId },
  ];
  await under("channel", async () => {
    expect(await placeOf(sessionId)).toEqual([...its, true]);
    expect(await placeOf(web)).toEqual([null, null, null]);
    for (const other of ["agent", "workspace"] as const) {
      await under(other, async () =>
        expect(await placeOf(sessionId)).toEqual([...its, false]),
      );
      expect(await placeOf(sessionId)).toEqual([...its, true]);
    }
  });
  expect(await placeOf(sessionId)).toEqual([null, null, null]);
  await under("agent", async () => {
    expect(await placeOf(sessionId)).toEqual([null, null, null]);
  });
});

/** The engine has none of the session's earlier turns. */
const NONE_HELD = { attemptId: "att-next", through: 0 };

/** Which turns of the session the console marks as having a post kept back. */
const marksOf = async (id: string) =>
  (
    await reader().listTurns(place.workspaceId as never, parseSessionId(id), {
      limit: 10,
    })
  )?.items.map((turn) => turn.thread_posts_stopped);

test.each([...STOP_REACHES])(
  "a post a stop of the %s kept from the thread is marked on its turn and told to the agent with each later turn, and never goes by itself",
  async (reach) => {
    const read = () => marksOf(sessionId);
    const told = (sequence: number, held = NONE_HELD) =>
      threadPostsParticipation.threadPosts(db, { sessionId, sequence }, held);

    const { id } = await threadPost({ body: { text: "The summary." } });
    expect(await read()).toEqual([undefined]);
    expect(await told(2)).toBeNull();
    await under(reach, async () => {
      expect(await read()).toEqual([true]);
    });

    expect(await read()).toEqual([true]);
    for (const later of [2, 3]) {
      const line = await told(later);
      expect(line).toContain("emergency stop");
      expect(line).toContain("Do not post them again unless");
      expect(line).toContain("| The summary.");
      // The turn that made it is one the engine still has, or is not.
      expect(await told(later, { ...NONE_HELD, through: 1 })).toBe(line);
    }
    // Not to the turn that made it, nor to another of the person's sessions.
    expect(await told(1)).toBeNull();
    const another = await attachedTo("C0OTHER");
    expect(
      await threadPostsParticipation.threadPosts(
        db,
        { sessionId: another, sequence: 2 },
        NONE_HELD,
      ),
    ).toBeNull();
    expect(await marksOf(another)).toEqual([undefined]);

    const outbox = createPostgresSlackOutboxStore(db);
    await outbox.closeUnaddressed();
    const going = await outbox.claim({ limit: 50, leaseMs: 30_000 });
    expect(going.map((row) => row.id)).not.toContain(id);
    // Its person is sent no message of it either.
    expect(await untold()).toEqual([]);
  },
);

test("a post lost another way is not marked as a stop's, and one of a deleted message is told of nowhere", async () => {
  const told = () =>
    threadPostsParticipation.threadPosts(
      db,
      { sessionId, sequence: 2 },
      NONE_HELD,
    );
  await threadPost({ status: "failed", errorCode: "channel_not_found" });
  expect(await told()).toBeNull();

  const ts = "100.2";
  const sources = {
    direct: [{ team_id: "T1", channel_id: "C1", ts }],
    inherited: [],
  };
  await db
    .update(schema.turns)
    .set({ sources })
    .where(eq(schema.turns.sessionId, sessionId));
  await threadPost({
    status: "failed",
    errorCode: "emergency_stopped",
    sources,
  });
  expect(await told()).not.toBeNull();
  expect(await marksOf(sessionId)).toEqual([true]);
  await db.insert(schema.deletedSources).values({
    workspaceId: place.workspaceId,
    teamId: "T1",
    channelId: "C1",
    ts,
    deletedAt: new Date(),
  });
  try {
    expect(await told()).toBeNull();
    expect(await marksOf(sessionId)).toEqual([undefined]);
  } finally {
    await db.delete(schema.deletedSources);
  }
});

test.each([
  ["pending", "member_unconfirmed", "checking"],
  ["failed", "not_member", "not_in_channel"],
  ["failed", "member_unconfirmed", "not_checked"],
  ["failed", "channel_not_found", undefined],
] as const)(
  "a post %s as %s is marked %s on its turn, and its person is told of it once",
  async (status, errorCode, held) => {
    const { id } = await threadPost({ status, errorCode });
    const read = async () =>
      (
        await reader().listTurns(
          place.workspaceId as never,
          parseSessionId(sessionId),
          { limit: 10 },
        )
      )?.items.map((turn) => turn.thread_post_held);
    expect(await read()).toEqual([held]);
    expect(await marksOf(sessionId)).toEqual([undefined]);
    expect(await untold()).toEqual([held ?? "post_failed"]);
    await place.post("notice", {
      sessionId,
      dedupeKey: `thread_post_${held === "checking" ? held : "end"}:${id}`,
    });
    expect(await untold()).toEqual([]);
  },
);

test("a direct message of its work ends under a stop of the channel, and one of another channel's goes", async () => {
  const elsewhere = await attachedTo("C0OTHER");
  const its = await place.post("approval_dm", { sessionId });
  const others = await place.post("approval_dm", { sessionId: elsewhere });
  await under("channel", async () => {});
  const rows = await db.select().from(schema.slackOutbox);
  const codeOf = (id: string) => rows.find((row) => row.id === id)?.errorCode;
  expect(codeOf(its.id)).toBe("emergency_stopped");
  expect(codeOf(others.id)).toBeNull();
});

test.each([...STOP_REACHES])(
  "once a stop of the %s is over, its person is told of no turn that ended before that",
  async (reach) => {
    for (const [status, stand] of [
      ["completed", "silent"],
      ["failed", "failed"],
      ["outcome_unknown", "failed"],
    ] as const) {
      await turnIs(sessionId, status);
      expect([status, await untold()]).toEqual([status, [stand]]);
      await under(reach, async () => {});
      expect([status, await untold()]).toEqual([status, []]);
      await db.delete(schema.slackOutbox);
    }
    // One the stop cut.
    await turnIs(sessionId, "running");
    await under(reach, async () => {
      expect(await statusOf(sessionId)).not.toBe("running");
    });
    expect(await untold()).toEqual([]);
  },
);

test("after a stop of the channel, its person is still told of a turn and a post of their session in another", async () => {
  const others = [await attachedTo("C0OTHER"), await attachedTo("C0THIRD")];
  await turnIs(others[0] as string, "completed");
  await turnIs(others[1] as string, "completed");
  await threadPost({
    sessionId: others[1],
    channelId: "C0THIRD",
    status: "failed",
    errorCode: "channel_not_found",
  });
  expect(await untold()).toEqual(["silent", "post_failed"]);
  await under("channel", async () => {});
  expect(await untold()).toEqual(["silent", "post_failed"]);
});

test.each([...STOP_REACHES])(
  "once a stop of the %s is over, its person is told of no post lost before that, or ended by it",
  async (reach) => {
    await turnIs(sessionId, "completed");
    await threadPost({ status: "failed", errorCode: "channel_not_found" });
    expect(await untold()).toEqual(["post_failed"]);
    await under(reach, async () => {});
    expect(await untold()).toEqual([]);

    const met = await threadPost({ claimed: true });
    await under(reach, async () => {});
    const rows = await db.select().from(schema.slackOutbox);
    expect(rows.find(({ id }) => id === met.id)).toMatchObject({
      status: "failed",
      errorCode: "emergency_stopped",
    });
    expect(await untold()).toEqual([]);

    // One on its way as the stop came, whose retry ends once it is over.
    const outbox = createPostgresSlackOutboxStore(db);
    const sending = await threadPost({ claimed: true });
    await db
      .update(schema.slackOutbox)
      .set({ status: "sending" })
      .where(eq(schema.slackOutbox.id, sending.id));
    await under(reach, async () => {});
    await outbox.settle(sending, {
      status: "pending",
      errorCode: "ratelimited",
      retryInMs: 0,
    });
    const [settled] = await db
      .select()
      .from(schema.slackOutbox)
      .where(eq(schema.slackOutbox.id, sending.id));
    expect(settled?.status).toBe("failed");
    expect(await untold()).toEqual([]);

    // One lost since is told of.
    await threadPost({ status: "failed", errorCode: "channel_not_found" });
    expect(await untold()).toEqual(["post_failed"]);
  },
);

test.each([...STOP_REACHES])(
  "a person is not asked of their account for a turn a stop of the %s met",
  async (reach) => {
    const serverId = randomUUID();
    await client.query(
      `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, network, connection_layers)
       VALUES ($1, $2, $3, 'https://mcp.example.com', 'bearer', 'public', '{user}')`,
      [serverId, place.workspaceId, `calendar-${reach}`],
    );
    const elsewhere = await attachedTo("C0OTHER");
    for (const [of, channelId] of [
      [place.sessionId, place.channelId],
      [elsewhere, "C0OTHER"],
    ] as const) {
      await insertAccountNeed(
        db,
        { sessionId: of, turn: 1, serverId },
        {
          workspaceId: place.workspaceId,
          agentId: place.agentId,
          requesterUserId: requester,
          slack: {
            requesterSlackUserId: "U0MINJI",
            teamId: "T1",
            channelId,
            threadTs: "100.1",
          },
        },
      );
    }
    const states = async () => {
      const asks = await db
        .select()
        .from(schema.mcpAccountAsks)
        .where(eq(schema.mcpAccountAsks.serverId, serverId));
      return [place.sessionId, elsewhere].map(
        (of) => asks.find((ask) => ask.sessionId === of)?.state,
      );
    };
    expect(await states()).toEqual(["needed", "needed"]);
    await under(reach, async () => {});
    expect(await states()).toEqual([
      "dropped",
      reach === "channel" ? "needed" : "dropped",
    ]);
  },
);
