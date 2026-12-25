import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WaitId } from "@werft-ai/contracts";
import {
  createPostgresSessionStops,
  createPostgresSlackOutboxStore,
  createPostgresWaitListStore,
  type Database,
} from "@werft-ai/db";
import { linkSlackAccount } from "@werft-ai/db/testing/linked-slack";
import { idOf, person } from "@werft-ai/db/testing/people";
import { fixtureSessionThread } from "@werft-ai/db/testing/session-thread";
import {
  armedWait,
  type WaitWorld,
  waitWorld,
} from "@werft-ai/db/testing/waits";
import {
  AuthorizationUndecidedError,
  type LinkedSubject,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { slackWaitRearmer } from "./slack-wait-rearm.ts";

type Deps = Parameters<typeof slackWaitRearmer>[0];

let client: PGlite;
let db: Database;
let world: WaitWorld;
let waitId: WaitId;
let presser: LinkedSubject;
let decided: "allow" | "deny" | Error;

beforeEach(async () => {
  decided = "allow";
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
  world = await waitWorld(db);
  // The session's thread is in C1 of T1.
  await fixtureSessionThread(db, world.sessionId);
  waitId = await armedWait(db, world);
  await createPostgresSessionStops(db).cancelQueued({
    principal: world.asker,
    sessionId: world.sessionId,
    idempotencyKey: "restart",
    restart: true,
  });
  presser = await colleague();
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** Someone else of the workspace, their Slack account linked. */
async function colleague() {
  const { workspaceId, agentId } = world;
  const userId = idOf(await person(db, workspaceId, "admin"));
  await linkSlackAccount(db, { workspaceId, agentId, userId, kind: "untold" });
  const { rows } = await client.query<{ id: string; revision: number }>(
    "SELECT id, revision FROM linked_accounts WHERE user_id = $1",
    [userId],
  );
  return {
    status: "linked",
    workspaceId,
    userId,
    role: "admin",
    linkedAccount: rows[0],
  } as unknown as LinkedSubject;
}

const rearmer = () =>
  slackWaitRearmer({
    db,
    secrets: () => ({ get: async () => "a-token" }) as never,
    botApi: {
      userInfo: async (_token: string, id: string) => ({ id, team_id: "T1" }),
    },
    authorization: {
      authorize: async () => {
        if (decided instanceof Error) throw decided;
        return { outcome: decided, reason_code: "ok", effective_scopes: [] };
      },
    },
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        installationId: crypto.randomUUID(),
      }),
    },
    links: { resolveLinkedSubject: async () => presser },
    bindings: {
      resolveSlackChannel: async () => null,
      findPendingApproval: async () => null,
      findLiveSlackChannel: async () => null,
    },
    outbox: createPostgresSlackOutboxStore(db),
    consoleOrigin: "https://console.example",
  } as unknown as Deps);

const press = (
  over: Partial<Parameters<ReturnType<typeof rearmer>["rearm"]>[0]> = {},
) =>
  rearmer().rearm({
    agentId: world.agentId,
    workspaceId: world.workspaceId,
    slackAppId: "app",
    appId: "A1",
    teamId: "T1",
    slackUserId: "U1",
    channelId: "C1",
    messageTs: "1700000000.000100",
    item: { s: world.sessionId, t: "wait", i: waitId, l: "en" },
    ...over,
  });

const openWaits = async () => {
  const { rows } = await client.query<{ asked_by_id: string }>(
    `SELECT asked_by_id FROM agent_waits
      WHERE state <> 'ended' AND rearmed_from = $1`,
    [waitId],
  );
  return rows.map((row) => row.asked_by_id);
};

test("a colleague who may write there arms it once, as their own", async () => {
  const first = await press();
  expect(first.result).toBe("armed");
  expect(first.blocks?.get(waitId)).toBe("rearmed");
  expect(await openWaits()).toEqual([
    (presser as unknown as { userId: string }).userId,
  ]);
  presser = await colleague();
  expect((await press()).result).toBe("rearmed");
  expect(await openWaits()).toHaveLength(1);
});

test("a press from another channel or agent's app, or of another session, reaches nothing", async () => {
  for (const elsewhere of [
    { channelId: "C2" },
    { agentId: crypto.randomUUID() },
    {
      item: {
        s: crypto.randomUUID(),
        t: "wait" as const,
        i: waitId,
        l: "en" as const,
      },
    },
  ]) {
    expect((await press(elsewhere)).result).toBe("unavailable");
  }
  expect(await openWaits()).toEqual([]);
});

test("someone the session is not theirs to write to, or with no linked account, arms nothing", async () => {
  decided = "deny";
  expect(await press()).toEqual({ result: "refused" });
  decided = "allow";
  presser = { status: "unlinked" } as LinkedSubject;
  expect(await press()).toEqual({ result: "unlinked" });
  expect(await openWaits()).toEqual([]);
});

test("a policy that cannot be read is a failure, not a refusal of the presser", async () => {
  decided = new AuthorizationUndecidedError(new Error("No policy"));
  await expect(press()).rejects.toBeInstanceOf(AuthorizationUndecidedError);
  expect(await openWaits()).toEqual([]);
});

test("what it arms again is the wait's own thread's to turn off", async () => {
  await press();
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM agent_waits WHERE rearmed_from = $1",
    [waitId],
  );
  const wait = await createPostgresWaitListStore(db).find(
    world.workspaceId,
    rows[0]?.id as WaitId,
  );
  expect(wait).toMatchObject({ state: "waiting", thread: { channelId: "C1" } });
});
