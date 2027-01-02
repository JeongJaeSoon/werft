// Which work an emergency stop reaches: a channel's threads with the code
// channels their work moved to, for the shared session of a thread and a
// person's own one attached to it alike; and what it leaves as it was.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import {
  parseAgentId,
  parseSessionId,
  parseUserId,
  parseWorkspaceId,
  SLACK_CHANNEL_THREAD_TS,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  accountAskCarriedOut,
  createPostgresMcpAccountAskStore,
  insertAccountNeed,
  openAccountAsk,
} from "../extensions/mcp/account-asks.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  STOP_REACHES,
  type StoppableThread,
  stoppableThread,
} from "../testing/emergency-stops.ts";
import { idOf, person } from "../testing/people.ts";
import { partitionedSession, settleSession } from "../testing/sessions.ts";
import { attachAskedSession } from "./account-ask-pass.ts";
import { createPostgresCodeChannelStore } from "./code-channels.ts";
import {
  emergencyStopBindingOf,
  emergencyStopHolds,
  stopAtSend,
} from "./emergency-stop-hold.ts";
import { createPostgresSlackFinishTells } from "./slack-finish-tells.ts";
import { createPostgresThreadPersonalSessionStore } from "./thread-personal-sessions.ts";

const CODE = "C0CODE";
const THREAD = "100.1";

let client: PGlite;
let db: Database;
let place: StoppableThread;
let requester: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  place = await stoppableThread(db);
  requester = idOf(await person(db, place.workspaceId, "member"));
}, 60_000);
afterEach(() => client.close());

/** A session of the thread's agent at work, in no thread. */
async function session(): Promise<string> {
  const [of] = await db
    .select({ release: schema.sessions.agentReleaseId })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, place.sessionId));
  if (!of?.release) throw new Error("no release");
  const id = await partitionedSession(db, `scope-${randomUUID()}`, {
    principal: { ownerId: place.workspaceId },
    agentReleaseId: of.release,
  });
  await db
    .update(schema.sessions)
    .set({ workspaceId: place.workspaceId })
    .where(eq(schema.sessions.id, id));
  await atWork(id);
  return id;
}
const atWork = (id: string) =>
  db
    .update(schema.turns)
    .set({ status: "running" })
    .where(eq(schema.turns.sessionId, id));

/** The shared session of another thread of the channel. */
async function sharedIn(threadTs: string): Promise<string> {
  const id = await session();
  const [link] = await db
    .select()
    .from(schema.sessionLinks)
    .where(eq(schema.sessionLinks.id, place.linkId));
  if (!link) throw new Error("no link");
  await db.insert(schema.sessionLinks).values({
    ...link,
    id: randomUUID(),
    sessionId: id,
    surfaceRef: `slack:T1:C1:${threadTs}`,
    threadId: threadTs,
    openedByTs: threadTs,
  });
  return id;
}

/** The person's own session attached to a thread. */
async function ownIn(
  channelId: string,
  threadTs: string,
  by: { agentId: string; installationId: string } = place,
): Promise<string> {
  const id = await session();
  await createPostgresThreadPersonalSessionStore(db).attach({
    sessionId: parseSessionId(id),
    workspaceId: parseWorkspaceId(place.workspaceId),
    agentId: parseAgentId(by.agentId),
    installationId: by.installationId,
    channelId,
    threadTs,
    requesterUserId: parseUserId(requester),
    postMode: "allow",
  });
  return id;
}

/** Moves the thread's work to the code channel; its binding there. */
async function moved(): Promise<string> {
  await client.query(
    "UPDATE slack_apps SET bot_scopes = ARRAY['code_channels:manage']",
  );
  await db
    .update(schema.surfaceBindings)
    .set({ externalShared: false, externalSharedAt: new Date() });
  const store = createPostgresCodeChannelStore(db);
  const asked = await store.ask({
    sessionId: place.sessionId,
    requestedBy: requester,
    slackUserId: "U0MINJI",
    locale: "en",
  });
  if (asked.outcome !== "asked") throw new Error(JSON.stringify(asked));
  await store.opened(asked.id, CODE);
  expect(
    await store.move(asked.id, { originPrivate: false, isPrivate: false }),
  ).toBe("moved");
  const [binding] = await db
    .select({ id: schema.surfaceBindings.id })
    .from(schema.surfaceBindings)
    .where(eq(schema.surfaceBindings.externalSurfaceId, CODE));
  if (!binding) throw new Error("no code channel");
  return binding.id;
}

describe("work that moved to a code channel", () => {
  type Stops = "channel" | "code channel";
  const CASES: [
    string,
    Stops[],
    Stops[],
    { work: boolean; beside: boolean },
  ][] = [
    ["the channel stopped", ["channel"], [], { work: true, beside: true }],
    [
      "the code channel stopped",
      ["code channel"],
      [],
      { work: true, beside: false },
    ],
    [
      "both stopped",
      ["channel", "code channel"],
      [],
      { work: true, beside: true },
    ],
    [
      "both stopped and the channel turned on",
      ["channel", "code channel"],
      ["channel"],
      { work: true, beside: false },
    ],
    [
      "both stopped and the code channel turned on",
      ["channel", "code channel"],
      ["code channel"],
      { work: true, beside: true },
    ],
    [
      "both stopped and turned on",
      ["channel", "code channel"],
      ["code channel", "channel"],
      { work: false, beside: false },
    ],
  ];

  test.each(CASES)(
    "with %s, the shared session and a person's own one are held alike",
    async (_name, stop, turnOn, held) => {
      await atWork(place.sessionId);
      const code = await moved();
      const works = {
        shared: place.sessionId,
        ownInThread: await ownIn(place.channelId, THREAD),
        ownInCodeChannel: await ownIn(CODE, SLACK_CHANNEL_THREAD_TS),
      };
      // Another thread of the channel, its work moved nowhere.
      const beside = {
        shared: await sharedIn("200.1"),
        own: await ownIn(place.channelId, "200.1"),
      };
      const unrelated = { own: await ownIn("C0OTHER", THREAD) };
      const bindingOf = { channel: place.bindingId, "code channel": code };

      for (const what of stop) await place.stop("channel", bindingOf[what]);
      for (const what of turnOn) await place.turnOn("channel", bindingOf[what]);

      const standing = async (of: Record<string, string>) => {
        const found: Record<string, unknown> = {};
        for (const [name, id] of Object.entries(of)) {
          const [turn] = await db
            .select({ status: schema.turns.status })
            .from(schema.turns)
            .where(eq(schema.turns.sessionId, id));
          found[name] = {
            held: await emergencyStopHolds(db, id),
            cut: turn?.status !== "running",
          };
        }
        return found;
      };
      const all = (of: object, as: { held: boolean; cut: boolean }) =>
        Object.fromEntries(Object.keys(of).map((name) => [name, as]));
      expect(await standing(works)).toEqual(
        all(works, { held: held.work, cut: true }),
      );
      expect(await standing(beside)).toEqual(
        all(beside, { held: held.beside, cut: stop.includes("channel") }),
      );
      expect(await standing(unrelated)).toEqual(
        all(unrelated, { held: false, cut: false }),
      );
      const left = stop.filter((what) => !turnOn.includes(what));
      for (const id of Object.values(works)) {
        const holding = await emergencyStopBindingOf(db, id);
        expect(holding?.only).toBe(
          left.length === 0 ? undefined : left.length === 1,
        );
      }
    },
  );

  test("a post of a person's own session to the thread ends under a stop of either, and one beside it by the channel's alone", async () => {
    const code = await moved();
    const own = await ownIn(place.channelId, THREAD);
    const beside = await ownIn(place.channelId, "200.1");
    const post = (sessionId: string, threadTs: string) =>
      place.post("thread_post", { sessionId, threadTs, sourcesTurn: 1 });
    const its = await post(own, THREAD);
    const other = await post(beside, "200.1");
    const codes = async () => {
      const rows = await db.select().from(schema.slackOutbox);
      return [its, other].map(
        (one) => rows.find(({ id }) => id === one.id)?.errorCode,
      );
    };
    await place.stop("channel", code);
    expect(await codes()).toEqual(["emergency_stopped", null]);
    await place.stop("channel");
    expect(await codes()).toEqual(["emergency_stopped", "emergency_stopped"]);
  });

  test("files on their way to a thread are stopped with either, and those beside it with the channel's alone", async () => {
    const code = await moved();
    const beside = await sharedIn("200.1");
    const by = await otherAgent();
    // Asked for in the channel, its thread in another.
    const elsewhere = await sharedIn("400.1");
    await db
      .update(schema.sessionLinks)
      .set({ channelId: "C0OTHER", surfaceRef: "slack:T1:C0OTHER:400.1" })
      .where(eq(schema.sessionLinks.sessionId, elsewhere));
    const conversationId = randomUUID();
    const channel = {
      workspaceId: place.workspaceId,
      teamId: "T1",
      channelId: place.channelId,
    };
    await db
      .insert(schema.channelContexts)
      .values({ id: randomUUID(), ...channel })
      .onConflictDoNothing();
    await db.insert(schema.conversations).values({
      id: conversationId,
      ...channel,
      agentId: place.agentId,
      kind: "channel",
    });
    await client.query(
      "UPDATE sessions SET parent_conversation_id = $1 WHERE id = $2",
      [conversationId, elsewhere],
    );
    const files = {
      its: place.sessionId,
      beside,
      elsewhere,
      others: await session(),
    };
    const [link] = await db
      .select()
      .from(schema.sessionLinks)
      .where(eq(schema.sessionLinks.sessionId, beside));
    if (!link) throw new Error("no link");
    // Another agent's, in the channel too; its release is not under test.
    await client.exec("SET session_replication_role = replica");
    await db.insert(schema.sessionLinks).values({
      ...link,
      ...by,
      id: randomUUID(),
      sessionId: files.others,
      surfaceRef: "slack:T1:C1:300.1",
      threadId: "300.1",
      openedByTs: "300.1",
    });
    await client.exec("SET session_replication_role = origin");
    await db.insert(schema.sessionSentFiles).values(
      Object.values(files).map((sessionId) => ({
        id: randomUUID(),
        sessionId,
        turnSequence: 1,
        attemptId: "att-1",
        linkId: place.linkId,
        position: 0,
        path: "out/a.csv",
        nextAt: new Date(Date.now() + 60_000),
      })),
    );
    const stopped = async () => {
      const rows = await db.select().from(schema.sessionSentFiles);
      return Object.entries(files).flatMap(([name, id]) =>
        rows.some((row) => row.sessionId === id && row.stoppedAt !== null)
          ? [name]
          : [],
      );
    };
    await place.stop("channel", code);
    expect(await stopped()).toEqual(["its"]);
    await place.stop("channel");
    expect(await stopped()).toEqual(["its", "beside", "elsewhere"]);
  });

  // Each differs from the stopped agent's work in one thing alone.
  test.each([
    ["another agent", async () => otherAgent()],
    [
      "another agent the install went on to",
      async () => ({
        agentId: (await otherAgent()).agentId,
        installationId: place.installationId,
      }),
    ],
    [
      "the agent in another Slack team",
      async () => ({
        agentId: place.agentId,
        installationId: await install(place.agentId, "T2"),
      }),
    ],
  ])(
    "a person's own sessions with %s go on, whichever of the channels is stopped",
    async (_name, of) => {
      await atWork(place.sessionId);
      const code = await moved();
      const by = await of();
      const own = [
        await ownIn(place.channelId, THREAD, by),
        await ownIn(CODE, SLACK_CHANNEL_THREAD_TS, by),
      ];
      for (const binding of [code, place.bindingId]) {
        await place.stop("channel", binding);
        expect(await emergencyStopHolds(db, place.sessionId)).toBe(true);
        for (const id of own) {
          expect(await emergencyStopHolds(db, id)).toBe(false);
          const [turn] = await db
            .select({ status: schema.turns.status })
            .from(schema.turns)
            .where(eq(schema.turns.sessionId, id));
          expect(turn?.status).toBe("running");
        }
        await place.turnOn("channel", binding);
      }
    },
  );

  type PlanNode = {
    "Relation Name"?: string;
    "Actual Rows": number;
    "Actual Loops": number;
    "Rows Removed by Filter"?: number;
    Plans?: PlanNode[];
  };
  type Planned = { Plan: PlanNode };
  const linksRead = (node: PlanNode): number =>
    (node["Relation Name"] === "session_links"
      ? (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) *
        node["Actual Loops"]
      : 0) + (node.Plans ?? []).reduce((all, of) => all + linksRead(of), 0);

  test("no statement of a stop or its end reads the threads' links once for each of people's own sessions", async () => {
    await atWork(place.sessionId);
    const code = await moved();
    await ownIn(place.channelId, THREAD);
    const [LINKS, OWN] = [200, 300];
    const copies = (table: string, over: string, count: number) =>
      client.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},
           to_jsonb(one) || jsonb_build_object(${over}))).*
         FROM (SELECT * FROM ${table} LIMIT 1) one,
           generate_series(1, ${count}) n`,
      );
    await client.exec("SET session_replication_role = replica");
    await copies(
      "session_links",
      `'id', gen_random_uuid(), 'session_id', gen_random_uuid(),
       'surface_ref', 'r' || n, 'channel_id', 'C' || n, 'thread_id', n || '.1'`,
      LINKS,
    );
    await copies(
      "thread_personal_sessions",
      `'session_id', gen_random_uuid(), 'channel_id', 'C' || n,
       'thread_ts', n || '.1'`,
      OWN,
    );
    await client.exec("SET session_replication_role = origin; ANALYZE");
    // Each statement of a transaction is first run for its plan, and undone.
    const read: number[] = [];
    const planned = (tx: Transaction): Transaction =>
      new Proxy(tx, {
        get(target, name) {
          const own = Reflect.get(target, name);
          if (name !== "query") {
            return typeof own === "function" ? own.bind(target) : own;
          }
          return async (...[text, ...rest]: Parameters<typeof tx.query>) => {
            if (text.includes("thread_personal_sessions")) {
              await target.exec("SAVEPOINT planned");
              const { rows } = await target.query<{ "QUERY PLAN": [Planned] }>(
                `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${text}`,
                rest[0],
              );
              await target.exec("ROLLBACK TO planned; RELEASE planned");
              for (const plan of rows[0]?.["QUERY PLAN"] ?? []) {
                read.push(linksRead(plan.Plan));
              }
            }
            return target.query(text, ...rest);
          };
        },
      });
    const transaction = client.transaction.bind(client);
    client.transaction = (work) => transaction((tx) => work(planned(tx)));
    await place.stop("channel", code);
    await place.turnOn("channel", code);
    expect(Math.max(...read)).toBeGreaterThanOrEqual(LINKS);
    // Read once for each of those sessions, it would be OWN times.
    expect(Math.max(...read)).toBeLessThan((OWN / 10) * LINKS);
  });
});

test("a message that work is done ends under a stop of any channel its session works in", async () => {
  const dm = () =>
    place.post("finish_dm", {
      body: {
        text: "done",
        finished: { channel_id: "C0ASKED", session_id: place.sessionId },
      },
    });
  const before = await dm();
  await place.stop("channel");
  const [row] = await db
    .select()
    .from(schema.slackOutbox)
    .where(eq(schema.slackOutbox.id, before.id));
  expect(row).toMatchObject({
    status: "failed",
    errorCode: "emergency_stopped",
  });
  expect((await stopAtSend(db, (await dm()).id)).ends).toBe(true);
});

test("a message that work is done goes though the channel of the same id is stopped in another Slack team", async () => {
  const dm = await place.post("finish_dm", {
    installationId: await install(place.agentId, "T2"),
  });
  await place.stop("channel");
  expect((await stopAtSend(db, dm.id)).ends).toBe(false);
  const [row] = await db
    .select({ status: schema.slackOutbox.status })
    .from(schema.slackOutbox)
    .where(eq(schema.slackOutbox.id, dm.id));
  expect(row?.status).toBe("pending");
});

test("a channel of the same id in two Slack teams is two channels: with both stopped, neither is all that holds the work", async () => {
  const installationId = await install(place.agentId, "T2");
  const [link] = await db
    .select()
    .from(schema.sessionLinks)
    .where(eq(schema.sessionLinks.id, place.linkId));
  if (!link) throw new Error("no link");
  const there = randomUUID();
  await db.insert(schema.surfaceBindings).values({
    id: there,
    workspaceId: place.workspaceId,
    agentId: place.agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: place.channelId,
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  await db.insert(schema.sessionLinks).values({
    ...link,
    id: randomUUID(),
    installationId,
    surfaceBindingId: there,
    surfaceRef: "slack:T2:C1:300.1",
    threadId: "300.1",
    openedByTs: "300.1",
    closedAt: new Date(),
    closedReason: "completed",
  });
  const only = async () =>
    (await emergencyStopBindingOf(db, place.sessionId))?.only;
  await place.stop("channel");
  expect(await only()).toBe(true);
  await place.stop("channel", there);
  expect(await only()).toBe(false);
});

test("the line of work handed on ends with its own turn's session alone", async () => {
  const another = await ownIn("C0OTHER", THREAD);
  await client.query(
    `INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
       receiver_agent_id, send_key, asked_by_user_id, person_wrote_at,
       giver_session_id, giver_turn_sequence, next_open_at)
     VALUES (gen_random_uuid(), $1, $2, $5, 'one', $3, now(), $4, 1, now())`,
    [
      place.workspaceId,
      place.agentId,
      requester,
      place.sessionId,
      (await otherAgent()).agentId,
    ],
  );
  for (const [session, turn] of [
    [place.sessionId, 1],
    [place.sessionId, 2],
    [another, 1],
  ]) {
    await client.query(
      `INSERT INTO handoff_lines (id, workspace_id, giver_session_id,
         giver_turn_sequence) VALUES (gen_random_uuid(), $1, $2, $3)`,
      [place.workspaceId, session, turn],
    );
  }
  await place.stop("channel");
  const { rows } = await client.query(
    `SELECT giver_session_id = $1 AS its, giver_turn_sequence AS turn
     FROM handoff_lines WHERE live ORDER BY turn`,
    [place.sessionId],
  );
  expect(rows).toEqual([
    { its: false, turn: 1 },
    { its: true, turn: 2 },
  ]);
});

/** Another agent of the workspace, with an install of its own. */
async function otherAgent() {
  const agentId = randomUUID();
  // The team that manages it is not under test.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
     VALUES ($1, $2, 'other', 'Other', gen_random_uuid())`,
    [agentId, place.workspaceId],
  );
  await client.exec("SET session_replication_role = origin");
  return { agentId, installationId: await install(agentId, "T1") };
}

/** An install of the agent's app, made when it has none, in a Slack team. */
async function install(agentId: string, teamId: string): Promise<string> {
  const installationId = randomUUID();
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url)
     SELECT gen_random_uuid(), $1, 'agent', $2, 'created', $3, 'x.c',
       'https://example.invalid/slack/callback'
     WHERE NOT EXISTS (SELECT 1 FROM slack_apps WHERE agent_id = $2)`,
    [place.workspaceId, agentId, `A${randomUUID().slice(0, 8).toUpperCase()}`],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id,
       status, bot_user_id, verified_at)
     SELECT $1, $2, app_id, $3, 'verified', 'UBOT2', now()
     FROM slack_apps WHERE agent_id = $4`,
    [installationId, place.workspaceId, teamId, agentId],
  );
  return installationId;
}

/** Work that is done, whose person is to be told so by a bell on its message. */
async function doneWithBell(at: {
  agentId: string;
  installationId: string;
  channelId: string;
  ts: string;
  teamId?: string;
}) {
  const id = await session();
  const teamId = at.teamId ?? "T1";
  await client.query(
    `UPDATE turns SET status = 'completed', slack_message = NULL,
       ended_at = now() - interval '1 hour' WHERE session_id = $1`,
    [id],
  );
  await settleSession(db, id);
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, session_id)
     VALUES ($1, $2, $6, $3, $4, 'mention', $5)`,
    [place.workspaceId, at.agentId, at.channelId, at.ts, id, teamId],
  );
  await client.query(
    `INSERT INTO slack_request_marks (workspace_id, agent_id, installation_id,
       team_id, channel_id, ts, ask_ts, shown, placed)
     VALUES ($1, $2, $3, $6, $4, $5, $5, 'eyes', '{eyes}')`,
    [
      place.workspaceId,
      at.agentId,
      at.installationId,
      at.channelId,
      at.ts,
      teamId,
    ],
  );
  await createPostgresSlackFinishTells(db).tellWhenDone({
    workspaceId: place.workspaceId,
    teamId,
    channelId: at.channelId,
    agentId: at.agentId,
    ts: at.ts,
    slackUserId: "U0MINJI",
  });
  return id;
}

test.each([...STOP_REACHES])(
  "after a stop of the %s, whoever asked in a channel or of an agent it does not reach is still told",
  async (reach) => {
    const own = place;
    const other = await otherAgent();
    const { channelId } = own;
    // Each differs from the first in one thing alone.
    const ts = "1.1";
    const bells = {
      done: { ...own, ts },
      ofAnotherChannel: { ...own, channelId: "C0OTHER", ts },
      ofAnotherAgent: { ...other, channelId, ts },
      inAnotherTeam: {
        agentId: own.agentId,
        installationId: await install(own.agentId, "T2"),
        teamId: "T2",
        channelId,
        ts,
      },
      ofAnotherMessage: { ...own, ts: "2.2" },
    };
    for (const [name, at] of Object.entries(bells)) {
      const id = await doneWithBell(at);
      if (name === "ofAnotherMessage") await atWork(id);
    }
    const waiting = async () => {
      const rows = await db.select().from(schema.slackFinishTells);
      return Object.entries(bells)
        .filter(([, at]) =>
          rows.some(
            (row) =>
              row.agentId === at.agentId &&
              row.teamId === ("teamId" in at ? at.teamId : "T1") &&
              row.channelId === at.channelId &&
              row.ts === at.ts,
          ),
        )
        .map(([name]) => name);
    };
    expect(await waiting()).toEqual(Object.keys(bells));
    await place.stop(reach);
    await place.turnOn(reach);
    expect(await waiting()).toEqual(
      {
        channel: [
          "ofAnotherChannel",
          "ofAnotherAgent",
          "inAnotherTeam",
          "ofAnotherMessage",
        ],
        agent: ["ofAnotherAgent", "ofAnotherMessage"],
        workspace: ["ofAnotherMessage"],
      }[reach],
    );
    // All of those but the work that was still going on.
    expect(await createPostgresSlackFinishTells(db).due(20)).toHaveLength(
      { channel: 3, agent: 1, workspace: 0 }[reach],
    );
  },
);

describe("what a person was asked of their own account", () => {
  /** A question of the session's turn about a server of its own. */
  async function need(sessionId = place.sessionId): Promise<string> {
    const serverId = randomUUID();
    await client.query(
      `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url,
         auth_kind, network, connection_layers)
       VALUES ($1, $2, $3, 'https://mcp.example.com', 'bearer', 'public', '{user}')`,
      [serverId, place.workspaceId, `server-${serverId.slice(0, 8)}`],
    );
    await insertAccountNeed(
      db,
      { sessionId, turn: 1, serverId },
      {
        workspaceId: place.workspaceId,
        agentId: place.agentId,
        requesterUserId: requester,
        slack: {
          requesterSlackUserId: "U0MINJI",
          teamId: "T1",
          channelId: place.channelId,
          threadTs: THREAD,
        },
      },
    );
    const [row] = await db
      .select({ id: schema.mcpAccountAsks.id })
      .from(schema.mcpAccountAsks)
      .where(eq(schema.mcpAccountAsks.serverId, serverId));
    if (!row) throw new Error("no need");
    return row.id;
  }
  async function opened(sessionId?: string): Promise<string> {
    const id = await need(sessionId);
    await openAccountAsk(db, id, ["allow", "review", "decline"]);
    return id;
  }
  const press = async (id: string, choice: "allow" | "review" | "decline") =>
    expect(
      await createPostgresMcpAccountAskStore(db).choose({ id, choice }),
    ).toBe(true);
  async function chose(choice: "allow" | "review" | "decline", of?: string) {
    const id = await opened(of);
    await press(id, choice);
    return id;
  }
  const row = async (id: string) =>
    (
      await db
        .select()
        .from(schema.mcpAccountAsks)
        .where(eq(schema.mcpAccountAsks.id, id))
    )[0];

  test.each([...STOP_REACHES])(
    "a stop of the %s takes back what was allowed and not done yet, and leaves what was done, declined or not answered",
    async (reach) => {
      const elsewhere = await ownIn("C0OTHER", THREAD);
      const waiting = {
        asked: await need(),
        allowed: await chose("allow"),
        reviewed: await chose("review"),
      };
      const stays = {
        open: await opened(),
        declined: await chose("decline"),
        done: await chose("allow"),
        ...(reach === "channel"
          ? { ofAnotherChannel: await chose("allow", elsewhere) }
          : {}),
      };
      await accountAskCarriedOut(db, stays.done);
      const before = new Map<string, Awaited<ReturnType<typeof row>>>();
      for (const [name, id] of Object.entries(stays)) {
        before.set(name, await row(id));
      }

      await place.stop(reach);
      const meanwhile = await chose("allow");
      for (const [name, id] of Object.entries(waiting)) {
        expect([name, await row(id)]).toMatchObject([
          name,
          { state: "dropped", chosen: null },
        ]);
      }
      await place.turnOn(reach);
      expect((await row(meanwhile))?.state).toBe("dropped");
      for (const [name, id] of Object.entries(stays)) {
        expect([name, await row(id)]).toEqual([name, before.get(name)]);
      }
    },
  );

  test("one allowed while the code channel its work moved to is stopped opens no session, then or later", async () => {
    const code = await moved();
    const open = () =>
      session().then((sessionId) =>
        db.transaction((tx) =>
          attachAskedSession(tx, { askId, sessionId, userId: requester }),
        ),
      );
    const askId = await opened();
    await place.stop("channel", code);
    await press(askId, "allow");
    await expect(open()).rejects.toThrow("is stopped");
    await place.turnOn("channel", code);
    await expect(open()).rejects.toThrow("opens no session");
    expect(await db.select().from(schema.threadPersonalSessions)).toHaveLength(
      0,
    );
  });
});
