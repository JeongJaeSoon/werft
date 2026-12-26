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

/** A session of the person's own, its first turn running, attached there. */
async function attachedTo(channelId: string): Promise<string> {
  const id = await partitionedSession(db, `attached-${randomUUID()}`, {
    principal: { ownerId: randomUUID() },
  });
  await db
    .update(schema.sessions)
    .set({ workspaceId: place.workspaceId })
    .where(eq(schema.sessions.id, id));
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
  await turnIs(id, "running");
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
  return (await unpostedAttachedTurns(db, 10)).map(
    ({ post }) => post?.end ?? "silent",
  );
}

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

test("a stop of the channel stops it, and one attached elsewhere goes on", async () => {
  const elsewhere = await attachedTo("C0OTHER");
  await under("channel", async () => {
    expect(await statusOf(sessionId)).not.toBe("running");
    expect(await emergencyStopHolds(db, sessionId)).toBe(true);
    expect(await statusOf(elsewhere)).toBe("running");
    expect(await emergencyStopHolds(db, elsewhere)).toBe(false);
  });
  expect(await emergencyStopHolds(db, sessionId)).toBe(false);
});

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
    for (const status of ["completed", "failed", "outcome_unknown"]) {
      await turnIs(sessionId, status);
      expect([status, await untold()]).toEqual([status, ["silent"]]);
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

test.each([...STOP_REACHES])(
  "once a stop of the %s is over, its person is told of no post lost before that, or ended by it",
  async (reach) => {
    await turnIs(sessionId, "completed");
    await threadPost({ status: "failed", errorCode: "channel_not_found" });
    expect(await untold()).toEqual(["failed"]);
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
    expect(await untold()).toEqual(["failed"]);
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
          requesterSlackUserId: "U0MINJI",
          teamId: "T1",
          channelId,
          threadTs: "100.1",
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
