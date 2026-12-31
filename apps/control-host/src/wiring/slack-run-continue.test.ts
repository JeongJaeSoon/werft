import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { SLACK_CHANNEL_THREAD_TS } from "@werft-ai/contracts";
import {
  createPostgresMemberStore,
  createPostgresRoutineStore,
  type Database,
  routineContinueKey,
} from "@werft-ai/db";
import { allowFor } from "@werft-ai/db/testing/member-manage-allow";
import { acting, idOf, person as memberOf } from "@werft-ai/db/testing/people";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "@werft-ai/db/testing/routines";
import { type LinkedSubject, SessionServiceError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { slackRunContinuer } from "./slack-run-continue.ts";

type Deps = Parameters<typeof slackRunContinuer>[0];

const THREAD = "1700000000.000100";
const LINE = "1700000000.000200";

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let runId: string;
let presser: LinkedSubject;
let allowed: boolean;
let deactivated: boolean;
let asked: { userId: string | undefined; sessionId: string; input: unknown }[];
let refuses: Error | null;
let link: {
  id: string;
  sessionId: string;
  channelId: string;
  threadId: string;
} | null;
let readBy: Awaited<ReturnType<Deps["codeChannels"]["ofLink"]>>;

const linked = (userId: string) =>
  ({
    status: "linked",
    workspaceId: world.workspaceId,
    userId,
    role: "member",
    linkedAccount: { id: crypto.randomUUID(), revision: 1 },
  }) as unknown as LinkedSubject;

const person = async () => {
  const id = crypto.randomUUID();
  await db.execute(sql`
    INSERT INTO users (id, email, display_name)
    VALUES (${id}::uuid, ${`${id}@example.com`}, 'someone')`);
  return id;
};

beforeEach(async () => {
  allowed = true;
  deactivated = false;
  asked = [];
  refuses = null;
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
  world = await routineWorld(db);
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(world),
  );
  runId = crypto.randomUUID();
  await db.execute(sql`
    INSERT INTO routine_runs (id, routine_id, scheduled_at, state, session_id,
      turn_sequence, ended_at)
    VALUES (${runId}::uuid, ${routine.id}::uuid, now(), 'ended',
      ${world.sessionId}::uuid, 1, now())`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key, status,
      slack_ts)
    SELECT gen_random_uuid(), ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, a.id, ${world.installationId}::uuid,
      'routine_notice', 'C1', ${THREAD},
      ${JSON.stringify({
        text: "실행하지 않은 작업: 볼륨 3개 삭제",
        locale: "ko",
        continue_run_id: runId,
      })}::jsonb, ${routineContinueKey(runId)}, 'sent', ${LINE}
    FROM slack_apps a WHERE a.agent_id = ${world.agentId}::uuid`);
  presser = linked(await person());
  link = {
    id: crypto.randomUUID(),
    sessionId: world.sessionId,
    channelId: "C1",
    threadId: THREAD,
  };
  readBy = null;
}, 60_000);

afterEach(async () => {
  await client.close();
});

const press = (
  over: Partial<
    Parameters<ReturnType<typeof slackRunContinuer>["continue"]>[0]
  > = {},
) =>
  slackRunContinuer({
    db,
    secrets: () => ({ get: async () => "a-token" }) as never,
    botApi: {
      userInfo: async (_token: string, id: string) => ({
        id,
        team_id: "T1",
        deleted: deactivated,
      }),
    },
    authorization: {
      authorize: async () => ({
        outcome: allowed ? "allow" : "deny",
        reason_code: "ok",
        effective_scopes: [],
      }),
    },
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        installationId: world.installationId,
      }),
    },
    links: { resolveLinkedSubject: async () => presser },
    bindings: {
      resolveSlackChannel: async () => null,
      findPendingApproval: async () => null,
      findLiveSlackChannel: async () => null,
    },
    sessions: {
      appendMessage: async (
        caller: { actor?: { userId?: string } },
        sessionId: string,
        input: unknown,
      ) => {
        if (refuses) throw refuses;
        asked.push({ userId: caller.actor?.userId, sessionId, input });
      },
    },
    threads: {
      find: async (installationId: string, ref: string) =>
        installationId === world.installationId && ref === `C1:${THREAD}`
          ? link
          : null,
    },
    codeChannels: { ofLink: async () => readBy },
    consoleOrigin: "https://console.example",
  } as unknown as Deps).continue({
    agentId: world.agentId,
    workspaceId: world.workspaceId,
    slackAppId: "app",
    appId: "A1",
    teamId: "T1",
    slackUserId: "U1",
    channelId: "C1",
    threadTs: THREAD,
    messageTs: LINE,
    runId,
    ...over,
  });

const continuedBy = async () =>
  (
    await client.query<{ by: string | null }>(
      "SELECT continued_by_user_id AS by FROM routine_runs WHERE id = $1",
      [runId],
    )
  ).rows[0]?.by;

/** What the run's line says once over, and whom that may mention. */
const lineSays = async () =>
  (
    await client.query(
      `SELECT body ->> 'over' AS over, body -> 'mention_user_ids' AS mention
       FROM slack_outbox WHERE dedupe_key = $1`,
      [routineContinueKey(runId)],
    )
  ).rows[0];

const userOf = (subject: LinkedSubject) =>
  (subject as unknown as { userId: string }).userId;

test("the run's session is asked in the presser's name to go on, with the run's own line apart from it as material", async () => {
  expect(await press()).toEqual({ result: "continued" });
  expect(await lineSays()).toEqual({
    over: "<@U1> 님이 이어서 시킴",
    mention: ["U1"],
  });
  expect(asked).toEqual([
    {
      userId: userOf(presser),
      sessionId: world.sessionId,
      input: {
        idempotencyKey: `routine_continue:${runId}`,
        body: {
          message: [
            "루틴이 실행하지 않고 남긴 작업을 이어서 해 주세요.",
            "",
            "The work to go on with now, as the routine's run wrote it:",
            "<<<DATA",
            "| 볼륨 3개 삭제",
            "DATA>>>",
          ].join("\n"),
          mode: "enqueue",
        },
      },
    },
  ]);
  expect(await continuedBy()).toBe(userOf(presser));
});

test("someone else's press after it asks nothing", async () => {
  await press();
  presser = linked(await person());
  expect(await press({ slackUserId: "U2" })).toEqual({ result: "taken" });
  expect(asked).toHaveLength(1);
  expect(await lineSays()).toMatchObject({ mention: ["U1"] });
});

test("the run keeps who had it go on once they are disabled, and nobody has it go on again", async () => {
  const owner = await memberOf(db, world.workspaceId, "owner");
  const leaving = await memberOf(db, world.workspaceId, "member");
  presser = linked(idOf(leaving));
  await press();
  const { outcome } = await createPostgresMemberStore(db).setAccess({
    decision: allowFor(acting(owner)),
    actor: acting(owner),
    userId: idOf(leaving),
    scope: "membership",
    disabled: true,
    reason: null,
    receiptId: crypto.randomUUID(),
  });
  expect(outcome).toBe("changed");
  expect(await continuedBy()).toBe(idOf(leaving));
  presser = linked(await person());
  expect(await press({ slackUserId: "U2" })).toEqual({ result: "taken" });
  expect(asked).toHaveLength(1);
});

test("[보안] a person who may not give this agent work, or with no linked account, continues nothing", async () => {
  allowed = false;
  expect(await press()).toEqual({ result: "refused" });
  allowed = true;
  presser = { status: "unlinked" } as LinkedSubject;
  expect(await press()).toEqual({ result: "unlinked" });
  expect([asked, await continuedBy()]).toEqual([[], null]);
});

test("a person whose Slack account is deactivated continues nothing", async () => {
  deactivated = true;
  await press();
  expect([asked, await continuedBy()]).toEqual([[], null]);
});

test("[보안] a press anywhere but on the run's own line reaches nothing", async () => {
  for (const elsewhere of [
    { channelId: "C2" },
    { threadTs: "1700000000.000900" },
    { messageTs: "1700000000.000900" },
    { workspaceId: crypto.randomUUID() },
    { agentId: crypto.randomUUID() },
    { runId: crypto.randomUUID() },
  ]) {
    expect(await press(elsewhere)).toEqual({ result: "unavailable" });
  }
  expect([asked, await continuedBy()]).toEqual([[], null]);
});

test("[보안] work moved to a code channel takes it only while all who read there are here too, and a thread that is not its session's takes nothing", async () => {
  const here = link as NonNullable<typeof link>;
  const moved = {
    ...here,
    channelId: "C0CODE",
    threadId: SLACK_CHANNEL_THREAD_TS,
  };
  link = moved;
  for (const [judged, result] of [
    ["no", "moved"],
    ["refused", "moved"],
    [null, "moved"],
    ["unknown", "unavailable"],
  ] as const) {
    readBy = judged;
    expect(await press()).toEqual({ result });
  }
  for (const other of [null, { ...here, sessionId: crypto.randomUUID() }]) {
    link = other;
    expect(await press()).toEqual({ result: "over" });
  }
  expect([asked, await continuedBy()]).toEqual([[], null]);
  link = moved;
  readBy = "yes";
  expect((await press()).result).toBe("continued");
});

test("a session that does not take it leaves the run to be continued, and says why", async () => {
  for (const [code, result] of [
    ["FORBIDDEN", "refused"],
    ["NOT_FOUND", "refused"],
    ["SESSION_CLOSED", "over"],
    ["BACKEND_UNAVAILABLE", "unavailable"],
  ] as const) {
    refuses = new SessionServiceError(code, "no");
    expect(await press()).toEqual({ result });
    expect(await continuedBy()).toBeNull();
    expect(await lineSays()).toEqual({ over: null, mention: null });
  }
  // No answer says nothing of whether the session has it: no one else asks.
  refuses = new Error("connection lost");
  await expect(press()).rejects.toThrow("connection lost");
  expect(await continuedBy()).toBe(userOf(presser));
  refuses = null;
  expect((await press()).result).toBe("continued");
});
