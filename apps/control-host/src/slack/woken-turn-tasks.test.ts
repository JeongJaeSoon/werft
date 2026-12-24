// What a turn a follow-up woke does with work it finds, as the Slack role wires
// it: the follow-up is set, woken, queued, leased, decided and ended by the
// real stores, and its task judged by the real policy and made by the real
// session service. The post that asked and Slack are stand-ins.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTopicId,
  type ConversationTurnId,
  conversationRuntimeIdSchema,
  scopesForRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpDueSince,
  followUpPlace,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "@werft-ai/db/testing/follow-ups";
import { teamPerson } from "@werft-ai/db/testing/people";
import {
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testSpecSource,
} from "@werft-ai/db/testing/spec-pins";
import { setWaitBudget } from "@werft-ai/db/testing/waits";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  callerFor,
  createConversationCalls,
  type DueFollowUp,
  type FollowUpRecord,
  followUpTurnIssues,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import { releaseOnConnection } from "../testing/releases.ts";
import { createFollowUpWakes } from "./follow-up-wakes.ts";
import { slackConversationTasks, slackMentionTurnEndings } from "./main.ts";

const MINUTE = 60_000;
const LEASE_MS = 3 * MINUTE;
const SOURCE_TS = "1700000000.000200";
const ENVIRONMENT = {
  EXECUTION_SLOT_LIMIT: "10",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
};
const sink = new MemoryLogSink();
const logger = new StructuredLogger({ sinks: [sink] });
const secretKey = SecretKey.fromHex(
  randomBytes(32).toString("hex"),
  "TEST_KEY",
);
const catalog = testCatalog();

let client: PGlite;
let db: schema.Database;
let world: FollowUpWorld;
let releaseId: string;
let place: { installationId: string; bindingId: string };
let person: { userId: string; slackUserId: string; linkId: string };
let threads = 0;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as schema.Database;
  world = await followUpWorld(db);
  place = await followUpPlace(db, world);
  await client.query(
    `UPDATE surface_bindings SET ceiling_actions = '{session.read,session.submit}'
     WHERE id = $1`,
    [place.bindingId],
  );
  await client.query(
    "UPDATE slack_installations SET status = 'verified', verified_at = now(), bot_user_id = 'U0BOT' WHERE id = $1",
    [place.installationId],
  );
  await db.insert(schema.agentIdentities).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    provider: "slack_bot",
    installationId: place.installationId,
    externalPrincipalId: "U0BOT",
    credentialRef: `slack_app:${place.installationId}/slack_bot_token`,
    status: "active",
  });
  releaseId = await releaseOnConnection(db, {
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    connection: testSpecSource().connection,
    model: TEST_MODEL,
    card: { capabilities: { tools: ["Read"], mcp: null, forbidden: [] } },
  });
  await setWaitBudget(db, world as never, 10);
  const userId = await teamPerson(db, world.workspaceId);
  person = { userId, slackUserId: "U0ASKER", linkId: randomUUID() };
  await db.insert(schema.linkedAccounts).values({
    id: person.linkId,
    workspaceId: world.workspaceId,
    userId,
    provider: "slack",
    externalTenant: FOLLOW_UP_TEAM,
    externalUserId: person.slackUserId,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  await db.insert(schema.slackPeopleKinds).values({
    installationId: place.installationId,
    slackUserId: person.slackUserId,
    kind: "member",
    seenAt: new Date(),
  });
}, 60_000);

afterEach(async () => {
  await client.close();
});

type Thread = { topicId: ConversationTopicId; threadTs: string };

async function newThread(): Promise<Thread> {
  threads += 1;
  const threadTs = `1700000000.${String(100 + threads).padStart(6, "0")}`;
  return { topicId: await followUpThread(db, world, threadTs), threadTs };
}

/** The person's mention in the thread, answered, that set a follow-up now due. */
async function dueFollowUp(
  topicId: ConversationTopicId,
  askedBy: FollowUpRecord["askedBy"] = { kind: "user", id: person.userId },
): Promise<FollowUpRecord> {
  const asked = await followUpTurn(db, world, topicId);
  const subject = {
    slackUserId: person.slackUserId,
    subject: {
      principal: {
        kind: "installation",
        id: place.installationId,
        owner_id: world.workspaceId,
        workspace_id: world.workspaceId,
        scopes: ["sessions:read", "sessions:write"],
      },
      actor_user_id: person.userId,
      linked_account: { id: person.linkId, revision: 1 },
      surface: {
        kind: "slack",
        binding_id: place.bindingId,
        channel_kind: "public_channel",
        slack_user_kind: "member",
        ceiling: {
          actions: ["session.read", "session.submit"],
          disclosure: "full",
        },
        agent_id: world.agentId,
        channel_id: FOLLOW_UP_CHANNEL,
      },
    },
  };
  await client.query(
    `UPDATE conversation_turns SET requester_kind = $2, requester_id = $3,
       slack_subject = $4, slack_installation_id = $5 WHERE id = $1`,
    [
      asked,
      askedBy.kind,
      askedBy.id,
      JSON.stringify(subject),
      place.installationId,
    ],
  );
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, conversation_turn_id)
     VALUES ($1, $2, $3, $4, $5, 'mention', $6)
     ON CONFLICT DO NOTHING`,
    [
      world.workspaceId,
      world.agentId,
      FOLLOW_UP_TEAM,
      FOLLOW_UP_CHANNEL,
      SOURCE_TS,
      asked,
    ],
  );
  const armed = await followUpArm(
    db,
    followUpArmInput(world, asked, { askedBy }),
  );
  if (armed.outcome !== "armed") throw new Error(armed.outcome);
  await client.query(
    `UPDATE conversation_turns SET state = 'decided', decision = 'no_reply',
       ended_at = now() WHERE id = $1`,
    [asked],
  );
  await followUpDueSince(db, armed.followUp.id, MINUTE);
  return armed.followUp;
}

type Decision = Parameters<
  ReturnType<
    typeof schema.createPostgresConversationReadToolStore
  >["recordDecision"]
>[0]["decision"];

const SPAWN: Decision = {
  tool: "spawn_task",
  goal: "fix the red check",
  done_when: "the check is green",
  reason: "the check is still red",
};

/** Wakes the follow-up and has its turn decide; the tools it was given. */
async function woken(followUp: FollowUpRecord, decision: Decision) {
  const calls = schema.createPostgresConversationCalls(db);
  const queue = schema.createPostgresConversationTurnQueue(db, secretKey);
  const followUps = schema.createPostgresToldFollowUps(db);
  const due = { followUp, channelId: FOLLOW_UP_CHANNEL, binding: null };
  const woke = await createFollowUpWakes({
    followUps,
    late: async () => {
      throw new Error("not late");
    },
    issue: followUpTurnIssues({ followUps, calls, catalog }),
    endTurn: createConversationCalls({ store: calls, catalog }).endTurn,
    queue,
    statuses: schema.createPostgresMentionTurnStatuses(db),
    catalog,
    runtimeKinds: ["claude_agent_sdk"],
    claimMs: MINUTE,
  })(due as DueFollowUp, {
    attempt: 1,
    late: false,
    dryRun: false,
    place: {
      block: null,
      asker: null,
      sharing: "internal",
      release: {
        id: releaseId,
        connection_id: TEST_CONNECTION_ID,
        runtime_config_snapshot: { model: TEST_MODEL },
      } as never,
    },
    text: "what woke it",
  });
  if (woke.outcome !== "queued") throw new Error(JSON.stringify(woke));
  const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
  const leased = await queue.lease({
    runtimeId,
    now: new Date(),
    leaseMs: LEASE_MS,
  });
  if (leased === null) throw new Error("not leased");
  const held = {
    turnId: leased.turn_id,
    leaseId: leased.lease_id,
    runtimeId,
  };
  expect(
    await schema
      .createPostgresConversationReadToolStore(db)
      .recordDecision({ ...held, decision }),
  ).toEqual({ outcome: "recorded", state: "decided" });
  await queue.report({
    ...held,
    result: { outcome: "completed", text: "", decision },
    now: new Date(),
  });
  return { turnId: woke.turnId, tools: leased.decision_tools ?? [] };
}

const tasks = () =>
  slackConversationTasks({
    db,
    pool: { connect: () => Promise.reject(new Error("not asked")) },
    environment: ENVIRONMENT,
    logger,
    secretKey,
    catalog: catalog as never,
    slack: {
      postEphemeral: async () => ({ httpStatus: 200, body: { ok: true } }),
    } as never,
    botToken: async () => "bot-token-for-tests",
    outbox: schema.createPostgresSlackOutboxStore(db),
    slackApiUrl: "https://slack.invalid/api",
    fetch: (async () => {
      throw new Error("Slack is not asked");
    }) as unknown as typeof fetch,
  });

/** The Slack role's pass over the turns that ended. */
const endings = () =>
  slackMentionTurnEndings({
    db,
    secretKey,
    catalog,
    slack: {} as never,
    botToken: async () => "bot-token-for-tests",
    logger,
    tasks: tasks(),
    limit: 10,
    claimMs: MINUTE,
    deadline: Date.now() + 30_000,
  });

const sessionTurns = async () =>
  (
    await client.query<{
      session_id: string;
      sequence: number;
      message: string;
      actor_id: string | null;
      requester_kind: string;
      requester_id: string;
      requester_auth: { root?: { requester_id: string } };
      sources: { direct: { ts: string }[] } | null;
    }>(
      `SELECT session_id, sequence, message, actor_id, requester_kind,
         requester_id, requester_auth, sources
       FROM turns ORDER BY created_at, sequence`,
    )
  ).rows;

const effectOf = async (turnId: ConversationTurnId) =>
  (
    await client.query<{ decision: string; task_effect: string | null }>(
      "SELECT decision, task_effect FROM conversation_turns WHERE id = $1",
      [turnId],
    )
  ).rows[0];

describe("a woken turn's task", () => {
  test("opens in the thread as the agent's own work, the person who asked its root; run again it makes no other", async () => {
    const thread = await newThread();
    const followUp = await dueFollowUp(thread.topicId);
    const { turnId, tools } = await woken(followUp, SPAWN);
    expect(tools).toEqual(
      expect.arrayContaining(["spawn_task", "route_to_task"]),
    );
    expect(await endings()).toMatchObject({ ended: 1, spawned: 1, failed: 0 });
    expect(await effectOf(turnId)).toEqual({
      decision: "spawn_task",
      task_effect: "opened",
    });
    // As after a crash between the session and the effect: it is found again.
    await client.query(
      "DELETE FROM conversation_turn_sessions WHERE turn_id = $1",
      [turnId],
    );
    await client.query(
      "UPDATE conversation_turns SET task_effect = NULL WHERE id = $1",
      [turnId],
    );
    expect(await tasks().spawn(turnId)).toBe("opened");
    const made = await sessionTurns();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      actor_id: null,
      requester_kind: "agent",
      requester_id: world.agentId,
      requester_auth: {
        method: "follow_up",
        follow_up_id: followUp.id,
        root: { requester_kind: "user", requester_id: person.userId },
      },
    });
    expect(made[0]?.message).toContain("| Goal: fix the red check");
    // The authors of what the turn read are judged with the task's tools.
    expect(made[0]?.sources?.direct.map((read) => read.ts)).toContain(
      SOURCE_TS,
    );
    const { rows } = await client.query(
      "SELECT thread_id, session_id FROM session_links",
    );
    expect(rows).toEqual([
      { thread_id: thread.threadTs, session_id: made[0]?.session_id },
    ]);
  });

  test("goes to the thread's open session when it has one, whichever tool it chose", async () => {
    const thread = await newThread();
    await woken(await dueFollowUp(thread.topicId), SPAWN);
    await endings();
    const [first] = await sessionTurns();
    const again = await woken(await dueFollowUp(thread.topicId), SPAWN);
    expect(await endings()).toMatchObject({ spawned: 0, routed: 1 });
    expect(await effectOf(again.turnId)).toEqual({
      decision: "route_to_task",
      task_effect: "routed",
    });
    const handed = await woken(await dueFollowUp(thread.topicId), {
      tool: "route_to_task",
      task_id: first?.session_id ?? "",
      reason: "it is the same work",
    });
    expect(await endings()).toMatchObject({ spawned: 0, routed: 1 });
    expect(await tasks().route(handed.turnId)).toBe("none");
    const made = await sessionTurns();
    expect(made.map((turn) => [turn.session_id, turn.sequence])).toEqual([
      [first?.session_id as string, 1],
      [first?.session_id as string, 2],
      [first?.session_id as string, 3],
    ]);
    for (const turn of made.slice(1)) {
      expect(turn).toMatchObject({
        actor_id: null,
        requester_kind: "agent",
        requester_auth: { root: { requester_id: person.userId } },
      });
      expect(turn.message).toContain("| what woke it");
    }
  });

  test("[보안] a session shown to fewer people since is not gone on with: the thread gets a new one", async () => {
    const thread = await newThread();
    await woken(await dueFollowUp(thread.topicId), SPAWN);
    await endings();
    const [first] = await sessionTurns();
    const narrowed = await schema.createPostgresSessionShareStore(db).set({
      principal: callerFor(
        {
          kind: "user",
          id: person.userId,
          workspace_id: world.workspaceId,
          role: "member",
          scopes: [...scopesForRole("member")],
        },
        { kind: "web" },
        randomUUID(),
      ),
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      sessionId: first?.session_id ?? "",
      scope: "private",
      userIds: [],
      teamIds: [],
      updatedBy: person.userId,
      receiptId: randomUUID(),
    });
    expect(narrowed.outcome).toBe("changed");
    const next = await woken(await dueFollowUp(thread.topicId), SPAWN);
    await endings();
    expect(await effectOf(next.turnId)).toMatchObject({
      task_effect: "opened",
    });
    const made = await sessionTurns();
    expect(made).toHaveLength(2);
    expect(made[1]?.session_id).not.toBe(first?.session_id);
  });

  test.each([
    [
      "is deactivated",
      "disabled",
      () =>
        client.query(
          "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
          [person.userId],
        ),
    ],
    [
      "took their Slack account back",
      "unlinked",
      () =>
        client.query(
          "UPDATE linked_accounts SET status = 'revoked', revoked_at = now(), revoked_reason = 'unlinked' WHERE id = $1",
          [person.linkId],
        ),
    ],
    [
      "is in a channel that may start no work now",
      "surface_ceiling",
      () => client.query("UPDATE surface_bindings SET ceiling_actions = '{}'"),
    ],
  ] as const)(
    "[보안] is refused when the person who asked %s: no session is made",
    async (_name, reason, change) => {
      const thread = await newThread();
      const { turnId } = await woken(await dueFollowUp(thread.topicId), SPAWN);
      await change();
      expect(await tasks().spawn(turnId)).toBe("refused");
      expect(
        sink.records
          .filter((line) => line.message === "Conversation task refused")
          .at(-1)?.fields?.reason,
      ).toBe(reason);
      expect(await sessionTurns()).toEqual([]);
    },
  );

  test("[보안] with no Werft user behind the follow-up, its turn may only answer or keep quiet, and a task it decided anyway opens nothing", async () => {
    const thread = await newThread();
    const { turnId, tools } = await woken(
      await dueFollowUp(thread.topicId, {
        kind: "slack_user",
        id: person.slackUserId,
      }),
      SPAWN,
    );
    expect([...tools].sort()).toEqual(["no_reply", "reply"]);
    expect(await endings()).toMatchObject({ ended: 1, spawned: 0, routed: 0 });
    expect(await effectOf(turnId)).toMatchObject({ task_effect: null });
    expect(await sessionTurns()).toEqual([]);
  });
});
