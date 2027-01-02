import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { RoutineLocalTime, RoutineTimeZone } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresAgentStore,
  createPostgresConversationStore,
  createPostgresRoutineStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackOutboxStore,
  type Database,
  purgeSlackCardTokens,
  rewrapInstallationMasterKey,
  slackCardToken,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  followUpThread,
  followUpTurn,
} from "@werft-ai/db/testing/follow-ups";
import { idOf, person } from "@werft-ai/db/testing/people";
import {
  makeFixtureRelease,
  releaseAgent,
} from "@werft-ai/db/testing/spec-pins";
import { StructuredLogger } from "@werft-ai/observability";
import { SecretKey, type SurfaceOutboxKind } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { reconcilerPass } from "../reconciler/main.ts";
import {
  createSlackBotApi,
  createSlackChannelKinds,
  drainSlackOutbox,
} from "../wiring/chat-slack.ts";
import { wireSlackOutbound } from "../wiring/slack-worker.ts";
import { cardTokenPurgeStep } from "./card-token-purge.ts";

// A deleted agent's routine cards say so in Slack. The bot token that takes
// is kept for that edit alone, and for ten minutes at most.

const CARD_TS = "1700000000.000300";
const ENDED = "The agent was deleted, so this routine no longer runs";

let client: PGlite;
let db: Database;
let key: SecretKey;
let botToken: string;
let workspaceId: string;
let agentId: string;
let slackAppId: string;
let installationId: string;
let admin: Awaited<ReturnType<typeof person>>;
let calls: { method: string; token: string | null; body: string }[];

const newKey = () => SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST");
const logger = new StructuredLogger({ sinks: [] });
const apps = () => createPostgresSlackAppStore(db, key);
const secrets = () => createPostgresSecretStore(db, key);

const fetchSlack = (async (
  input: string | URL | Request,
  init?: RequestInit,
) => {
  const url = new URL(input instanceof Request ? input.url : input);
  calls.push({
    method: url.pathname.split("/").at(-1) ?? "",
    token: new Headers(init?.headers).get("authorization"),
    body: String(init?.body),
  });
  return Response.json({ ok: true, ts: CARD_TS, channel: FOLLOW_UP_CHANNEL });
}) as typeof fetch;

/** An agent with the Slack app Werft made for it, in one channel. */
beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
  key = newKey();
  calls = [];
  botToken = randomUUID();
  workspaceId = randomUUID();
  slackAppId = randomUUID();
  installationId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  agentId = (await releaseAgent(db, releaseId)).agentId;
  await db
    .update(schema.agents)
    .set({ activeReleaseId: releaseId, activationRevision: 0 })
    .where(eq(schema.agents.id, agentId));
  admin = await person(db, workspaceId, "owner");
  await apps().beginAgentApp({
    workspaceId,
    agentId,
    actor: null,
    redirectUrl: "https://console.example/cb",
    newId: slackAppId,
    staleBefore: new Date(0),
    replaceUncertain: false,
  });
  const appId = `A0${randomBytes(4).toString("hex").toUpperCase()}`;
  await apps().finishCreate({
    workspaceId,
    slackAppId,
    tokenUserId: "U0MAKER",
    tokenTeamId: null,
    created: {
      appId,
      clientId: "1.2",
      clientSecret: randomUUID(),
      signingSecret: randomUUID(),
    },
  });
  await apps().storeBotToken({
    workspaceId,
    slackAppId,
    botToken,
    scopes: ["chat:write"],
    actor: null,
  });
  await db.execute(sql`
    INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
    VALUES (${installationId}::uuid, ${workspaceId}::uuid, ${appId},
      ${FOLLOW_UP_TEAM})`);
}, 60_000);

afterEach(() => client.close());

/** A post of the app in the channel, sent already unless told. */
async function post(row: {
  kind: SurfaceOutboxKind;
  dedupeKey: string;
  body: object;
  ts?: string | null;
  turnId?: string;
  settleState?: string;
}): Promise<string> {
  const id = randomUUID();
  const ts = row.ts === undefined ? CARD_TS : row.ts;
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key, status,
      slack_ts, conversation_turn_id, settle_state)
    VALUES (${id}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      ${slackAppId}::uuid, ${installationId}::uuid, ${row.kind},
      ${FOLLOW_UP_CHANNEL}, '1700000000.000100', ${JSON.stringify(row.body)}::jsonb,
      ${row.dedupeKey}, ${ts === null ? "pending" : "sent"}, ${ts},
      ${row.turnId ?? null}::uuid, ${row.settleState ?? null})`);
  return id;
}

/** A routine turned on from its draft card in Slack; the card's row. */
async function routineCard(): Promise<string> {
  const conversation = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: FOLLOW_UP_TEAM,
    channelId: FOLLOW_UP_CHANNEL,
  });
  const world = { workspaceId, agentId, conversationId: conversation.id };
  const topicId = await followUpThread(db, world, "1700000000.000100");
  const turnId = await followUpTurn(db, world, topicId);
  const schedule = {
    kind: "daily" as const,
    time: "09:00" as RoutineLocalTime,
  };
  const routine = {
    id: randomUUID(),
    workspaceId,
    agentId,
    createdByUserId: null,
    name: "Nightly report",
    instructions: "Sum up the day's failed builds.",
    schedule,
    timeZone: "Asia/Seoul" as RoutineTimeZone,
    installationId,
    channelId: FOLLOW_UP_CHANNEL,
    threadTs: null,
    talk: null,
    runTokenMax: null,
    kind: "task" as const,
    sources: null,
    nextRunAt: Date.now() + 3_600_000,
  };
  await createPostgresRoutineStore(db).create(routine);
  const proposalId = randomUUID();
  await db.execute(sql`
    INSERT INTO routine_proposals (id, workspace_id, agent_id, conversation_id,
      topic_id, turn_id, installation_id, channel_id, draft, state, expires_at,
      started_by_user_id, started_at, routine_id)
    VALUES (${proposalId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      ${conversation.id}::uuid, ${topicId}::uuid, ${turnId}::uuid,
      ${installationId}::uuid, ${FOLLOW_UP_CHANNEL}, '{}'::jsonb, 'started',
      now() + interval '1 day', ${idOf(admin)}::uuid, now(),
      ${routine.id}::uuid)`);
  return post({
    kind: "routine_proposal",
    dedupeKey: `routine_proposal:${turnId}`,
    turnId,
    settleState: "settled",
    body: {
      text: "Here is the routine you asked for.",
      locale: "en",
      routine_proposal: {
        id: proposalId,
        name: routine.name,
        instructions: routine.instructions,
        schedule,
        time_zone: routine.timeZone,
        next_run_at: "2026-12-18T00:00:00.000Z",
        thread_ts: null,
        on_count: 1,
        runs_within_day: 1,
        run_token_max: null,
      },
    },
  });
}

async function deleteAgent() {
  const deleted = await createPostgresAgentStore(db).archive({
    principal: admin,
    workspaceId,
    agentId,
    deletedBy: idOf(admin),
  });
  expect(deleted.outcome).toBe("archived");
}

/** The Slack role's outbox pass, as it is wired. */
async function pass() {
  const outbox = createPostgresSlackOutboxStore(db);
  const wired = wireSlackOutbound({
    posts: outbox,
    apiUrl: "http://slack.invalid/api/",
    fetch: fetchSlack,
    secrets: secrets(),
    consoleOrigin: null,
    logger,
  });
  await drainSlackOutbox({
    outbox,
    slack: wired.api,
    botToken: wired.botToken,
    cardToken: (workspace, app) =>
      slackCardToken(db, key, { workspaceId: workspace, slackAppId: app }),
    delivery: wired.delivery,
    foot: wired.foot,
    sharingOf: async () => "internal",
    logger,
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 20_000,
  });
}

const purposesLeft = async () =>
  (
    await db
      .select({ purpose: schema.secretValues.purpose })
      .from(schema.secretValues)
  ).map(({ purpose }) => purpose);

const kept = () => slackCardToken(db, key, { workspaceId, slackAppId });

const keptFor = (minutes: number) =>
  db.execute(
    sql`UPDATE secret_values SET updated_at = now() - make_interval(mins => ${minutes})`,
  );

const settleStateOf = async (id: string) =>
  (
    await db
      .select({ state: schema.slackOutbox.settleState })
      .from(schema.slackOutbox)
      .where(eq(schema.slackOutbox.id, id))
  )[0]?.state;

test("its app kept, the routine's card is drawn again as ended, and the token goes", async () => {
  const card = await routineCard();
  await deleteAgent();
  expect(await purposesLeft()).toEqual(["slack_card_token"]);

  await pass();
  expect(calls.map(({ method, token }) => [method, token])).toEqual([
    ["chat.update", `Bearer ${botToken}`],
  ]);
  expect(calls[0]?.body).toContain(CARD_TS);
  expect(
    decodeURIComponent(calls[0]?.body ?? "").replaceAll("+", " "),
  ).toContain(ENDED);
  expect(await settleStateOf(card)).toBe("settled");

  await cardTokenPurgeStep(db, logger);
  expect(await purposesLeft()).toEqual([]);
  await pass();
  expect(calls).toHaveLength(1);
});

test("its app deleted with it, the card stays as it is and nothing fails", async () => {
  const card = await routineCard();
  const deleted = await apps().deleteApp({
    workspaceId,
    slackAppId,
    actor: null,
  });
  expect(deleted.outcome).toBe("deleted");
  await deleteAgent();
  expect(await settleStateOf(card)).toBe("settled");
  expect(await purposesLeft()).not.toContain("slack_card_token");
  await pass();
  expect(calls).toEqual([]);
});

test("its app deleted minutes after it takes the kept token along", async () => {
  await routineCard();
  await deleteAgent();
  await apps().deleteApp({ workspaceId, slackAppId, actor: null });
  expect(await purposesLeft()).toEqual([]);
});

test("with no routine turned on from a card, nothing is kept", async () => {
  await deleteAgent();
  expect(await purposesLeft()).toEqual([]);
});

test("the card of a routine a person deleted before keeps nothing for the others", async () => {
  await routineCard();
  const store = createPostgresRoutineStore(db);
  const [fromCard] = await store.list(workspaceId, agentId);
  if (!fromCard) throw new Error("the card turned no routine on");
  await store.remove(fromCard.id);
  await store.create({
    ...fromCard,
    id: randomUUID(),
    nextRunAt: Date.now() + 3_600_000,
  } as never);
  await deleteAgent();
  expect(await purposesLeft()).toEqual([]);
});

test("the card of an agent deleted before the upgrade is left as it is", async () => {
  const card = await routineCard();
  await db
    .update(schema.agents)
    .set({ status: "archived", deletedAt: new Date(), deletedBy: idOf(admin) })
    .where(eq(schema.agents.id, agentId));
  expect(await schema.endLaterWorkOfDeletedAgents(db)).toBe(1);
  expect(await settleStateOf(card)).toBe("settled");
  await pass();
  expect(calls).toEqual([]);
});

test("[보안] the kept token posts nothing new", async () => {
  await routineCard();
  await deleteAgent();
  const waiting = await post({
    kind: "failure_notice",
    dedupeKey: `line:${randomUUID()}`,
    body: { text: "a new line", locale: "en" },
    ts: null,
  });
  await pass();
  expect(calls.map(({ method }) => method)).toEqual(["chat.update"]);
  const [row] = await db
    .select({ ts: schema.slackOutbox.slackTs })
    .from(schema.slackOutbox)
    .where(eq(schema.slackOutbox.id, waiting));
  expect(row?.ts).toBeNull();
});

test("[보안] the kept token edits no other card of the app", async () => {
  await routineCard();
  await deleteAgent();
  await post({
    kind: "input_notice",
    // One no request is open for, which its redraw says is done.
    dedupeKey: `input:${randomUUID()}:1`,
    body: { text: "Which one?", locale: "en" },
    ts: "1700000000.000400",
    settleState: "due",
  });
  await pass();
  expect(calls).toHaveLength(1);
  expect(calls[0]?.body).toContain(CARD_TS);
});

test("[보안] no event is taken in for the app: what checks one is gone", async () => {
  await routineCard();
  await deleteAgent();
  const owner = { kind: "slack_app" as const, id: slackAppId };
  for (const purpose of [
    "slack_signing_secret",
    "slack_client_secret",
    "slack_bot_token",
  ] as const) {
    expect(await secrets().get({ workspaceId, owner, purpose })).toBeNull();
  }
  expect(await kept()).toBe(botToken);
});

test("[보안] no channel is read with the kept token", async () => {
  await routineCard();
  await deleteAgent();
  await expect(
    createSlackChannelKinds({
      apps: { findForAgent: async () => ({ id: slackAppId }) as never },
      secrets: secrets(),
      slack: createSlackBotApi({
        apiUrl: "http://slack.invalid/api/",
        fetch: fetchSlack,
      }),
    }).kindOf(workspaceId, agentId, FOLLOW_UP_CHANNEL),
  ).rejects.toThrow();
  expect(calls).toEqual([]);
});

test("[보안] after ten minutes it is not used, though nothing destroyed it", async () => {
  await routineCard();
  await deleteAgent();
  await keptFor(9);
  expect(await kept()).toBe(botToken);
  await keptFor(10);
  expect(await kept()).toBeNull();
  await pass();
  expect(calls).toEqual([]);
  expect(await purposesLeft()).toEqual(["slack_card_token"]);
});

test("a purge leaves it while its card is owed, and the reconciler destroys it once its time is over", async () => {
  await routineCard();
  await deleteAgent();
  expect(await purgeSlackCardTokens(db)).toBe(0);
  await keptFor(10);
  const reconcile = (dryRun: boolean) =>
    reconcilerPass(
      db as unknown as NodePgDatabase<typeof tables>,
      {},
      logger,
      dryRun,
    );
  await reconcile(true);
  expect(await purposesLeft()).toEqual(["slack_card_token"]);
  await reconcile(false);
  expect(await purposesLeft()).toEqual([]);
});

test("a new master key opens it still, its time unchanged", async () => {
  await routineCard();
  await deleteAgent();
  await keptFor(9);
  const next = newKey();
  const rewrapped = await rewrapInstallationMasterKey(db, key, next);
  expect(rewrapped.stopped).toBeNull();
  key = next;
  expect(await kept()).toBe(botToken);
  await keptFor(10);
  expect(await kept()).toBeNull();
});
