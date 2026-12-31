import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";
import {
  type Caller,
  createPendingRequestService,
  type SessionCatalog,
  SessionServiceError,
  type WorkerGateway,
} from "@werft-ai/platform";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  events,
  memberTeams,
  noApproverNotices,
  pendingRequests,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
  workspaces,
} from "./schema.ts";
import { noteNoApprover } from "./sessions/no-approver-notices.ts";
import { slackSessionThreadNotices } from "./surface/model-cut-notices.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
  testSessionCatalog,
} from "./testing/spec-pins.ts";

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

// The words each language gives, as the thread and the page read them.
const GOLDEN = {
  ko: {
    noApprover:
      "이 요청을 승인할 수 있는 사람이 없어 진행하지 않았습니다. 에이전트 관리자를 지정해 주세요.",
    noApproverChannel:
      "이 요청을 승인할 수 있는 사람이 이 채널에 없어 진행하지 않았습니다. 에이전트 관리자가 이 채널에 참여하고 Slack 계정을 연결하게 해 주세요.",
  },
  en: {
    noApprover:
      "No one can approve this request, so it was not carried out. Please assign a manager to this agent.",
    noApproverChannel:
      "No one in this channel can approve this request, so it was not carried out. Ask an agent manager to join this channel and connect their Slack account.",
  },
  ja: {
    noApprover:
      "このリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者を指定してください。",
    noApproverChannel:
      "このチャンネルにはこのリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者にこのチャンネルへの参加とSlackアカウントの連携を依頼してください。",
  },
} as const;

let client: PGlite;
let db: Database;
let owner: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  owner = await newWorkspaceAdmin(db);
});

afterEach(async () => {
  await client.close();
});

const noApproverEvents = (sessionId: string) =>
  db
    .select({ payload: events.payload, turnId: events.turnId })
    .from(events)
    .where(
      and(
        eq(events.sessionId, sessionId),
        sql`${events.payload} ->> 'subtype' = 'no_approver'`,
      ),
    );

const noticeRows = (sessionId: string) =>
  db
    .select({ requestId: noApproverNotices.requestId })
    .from(noApproverNotices)
    .where(eq(noApproverNotices.sessionId, sessionId));

describe("a request refused as NO_APPROVER, through the worker gateway", () => {
  /**
   * A session whose worker is asking; `refuse` decides whether the gateway
   * finds no one to answer. Each call of `gatewayOf` is a fresh gateway and
   * store over the same database, as a restarted control plane is.
   */
  async function asking(refuse: boolean) {
    const judged = {
      refuse,
      unattended: false,
      switchedOff: null as AgentError | null,
    };
    const gatewayOf = (): WorkerGateway =>
      testWorkerGateway(db, CATALOG, {
        pending: createPostgresWorkerPendingStore(db),
        noApprover: async () =>
          judged.unattended
            ? { place: "scheduled", unattended: true }
            : judged.refuse
              ? { place: "scheduled" }
              : null,
        switchedOff: async () => judged.switchedOff,
        companyRules: {
          rulesOf: async () =>
            companyRules({
              name: "고객 번호",
              regex: /customer-\d+/g,
              blocksPush: false,
            }),
          eventsBefore: async () => [],
        },
      });
    const gateway = gatewayOf();
    const { sessionId, principal, scope } = await claimedSession(
      db,
      gateway,
      owner,
    );
    const next = await gateway.nextInput(principal, scope);
    if (!next.input) throw new Error("no input delivered");
    const turnId = next.input.turn_id;
    const register = (via: WorkerGateway, requestId: string, reason?: string) =>
      via
        .registerPending(principal, {
          ...scope,
          turn_id: turnId,
          request_id: requestId,
          input_hash: "a".repeat(64),
          request: {
            kind: "permission",
            tool: "Bash",
            input: { command: "ls" },
            ...(reason && { classifier: { verdict: "blocked", reason } }),
          },
        })
        .catch((error: unknown) => error);
    return { sessionId, gateway, gatewayOf, register, judged };
  }

  test("tells once, and a retry, a duplicate delivery or a restarted control plane tells no one again", async () => {
    const { sessionId, gateway, gatewayOf, register } = await asking(true);
    const refusals = [
      await register(gateway, "toolu_once"),
      // The worker's retry of a registration whose answer it lost.
      await register(gateway, "toolu_once"),
      // The same delivery again, side by side.
      ...(await Promise.all([
        register(gateway, "toolu_once"),
        register(gateway, "toolu_once"),
      ])),
      // A control plane started again since.
      await register(gatewayOf(), "toolu_once"),
    ];
    for (const refused of refusals) {
      expect(refused).toMatchObject({ status: 409, code: "NO_APPROVER" });
    }
    const told = await noApproverEvents(sessionId);
    expect(told.map((row) => row.payload)).toEqual([
      {
        type: "system",
        subtype: "no_approver",
        request_id: "toolu_once",
        place: "scheduled",
      },
    ]);
    expect(told[0]?.turnId).not.toBeNull();
    expect(await noticeRows(sessionId)).toEqual([{ requestId: "toolu_once" }]);
    // No pending row: the refusal still writes no request anyone could answer.
    expect(
      await db
        .select()
        .from(pendingRequests)
        .where(eq(pendingRequests.sessionId, sessionId)),
    ).toEqual([]);
  });

  test("the first two deliveries side by side tell once", async () => {
    const { sessionId, gateway, gatewayOf, register } = await asking(true);
    const refusals = await Promise.all([
      register(gateway, "toolu_race"),
      register(gatewayOf(), "toolu_race"),
    ]);
    for (const refused of refusals) {
      expect(refused).toMatchObject({ status: 409, code: "NO_APPROVER" });
    }
    expect(await noApproverEvents(sessionId)).toHaveLength(1);
    expect(await noticeRows(sessionId)).toEqual([{ requestId: "toolu_race" }]);
  });

  test("a request already waiting stands when no one may answer it since", async () => {
    const { sessionId, gateway, register, judged } = await asking(false);
    expect(await register(gateway, "toolu_waits")).toMatchObject({
      request_id: "toolu_waits",
    });
    judged.refuse = true;
    expect(await register(gateway, "toolu_waits")).toMatchObject({
      request_id: "toolu_waits",
    });
    expect(await noApproverEvents(sessionId)).toEqual([]);
    expect(await noticeRows(sessionId)).toEqual([]);
  });

  test("one whose tool's switch is off is refused with why, nobody is asked or told, and one already waiting stands", async () => {
    const { sessionId, gateway, register, judged } = await asking(false);
    expect(await register(gateway, "toolu_waits")).toMatchObject({
      request_id: "toolu_waits",
    });
    const off = agentError("ACTIONS_OFF");
    judged.switchedOff = off;
    expect(await register(gateway, "toolu_off")).toMatchObject({
      status: 409,
      code: "GITHUB_REFUSED",
      message: agentErrorJson(off),
    });
    expect(await register(gateway, "toolu_waits")).toMatchObject({
      request_id: "toolu_waits",
    });
    expect(
      await db
        .select({ requestId: pendingRequests.requestId })
        .from(pendingRequests)
        .where(eq(pendingRequests.sessionId, sessionId)),
    ).toEqual([{ requestId: "toolu_waits" }]);
    expect(await noApproverEvents(sessionId)).toEqual([]);
    expect(await noticeRows(sessionId)).toEqual([]);
  });

  test("a routine's work is refused with the record alone: what it was, once, no one told, and one already waiting stands", async () => {
    const { sessionId, gateway, gatewayOf, register, judged } =
      await asking(false);
    expect(await register(gateway, "toolu_waits")).toMatchObject({
      request_id: "toolu_waits",
    });
    judged.unattended = true;
    for (const via of [gateway, gateway, gatewayOf()]) {
      expect(await register(via, "toolu_run")).toMatchObject({
        status: 409,
        code: "NO_APPROVER",
        message: expect.stringContaining("without asking anyone"),
      });
    }
    expect(await register(gateway, "toolu_waits")).toMatchObject({
      request_id: "toolu_waits",
    });
    const kept = await db
      .select({ payload: events.payload, turnId: events.turnId })
      .from(events)
      .where(
        and(
          eq(events.sessionId, sessionId),
          sql`${events.payload} ->> 'subtype' = 'unattended_refusal'`,
        ),
      );
    expect(kept.map((row) => row.payload)).toEqual([
      {
        type: "system",
        subtype: "unattended_refusal",
        request_id: "toolu_run",
        tool: "Bash",
      },
    ]);
    expect(kept[0]?.turnId).not.toBeNull();
    expect(await noticeRows(sessionId)).toEqual([{ requestId: "toolu_run" }]);
    expect(await noApproverEvents(sessionId)).toEqual([]);
    expect(
      await db
        .select({ key: slackOutbox.dedupeKey })
        .from(slackOutbox)
        .where(eq(slackOutbox.sessionId, sessionId)),
    ).toEqual([]);
    expect(
      await db
        .select({ requestId: pendingRequests.requestId })
        .from(pendingRequests)
        .where(eq(pendingRequests.sessionId, sessionId)),
    ).toEqual([{ requestId: "toolu_waits" }]);
  });

  test("[보안] why a routine's work was refused is kept with what the workspace's rules find hidden", async () => {
    const { sessionId, gateway, register, judged } = await asking(false);
    judged.unattended = true;
    await register(gateway, "toolu_run", "It writes to customer-42.");
    const kept = await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.sessionId, sessionId),
          sql`${events.payload} ->> 'subtype' = 'unattended_refusal'`,
        ),
      );
    expect(kept.map((row) => row.payload)).toMatchObject([
      { reason: "It writes to [Hidden value: 고객 번호]." },
    ]);
  });

  test("each request refused is told once of its own", async () => {
    const { sessionId, gateway, register } = await asking(true);
    await register(gateway, "toolu_a");
    await register(gateway, "toolu_b");
    await register(gateway, "toolu_a");
    expect(
      (await noApproverEvents(sessionId))
        .map((row) => (row.payload as { request_id: string }).request_id)
        .sort(),
    ).toEqual(["toolu_a", "toolu_b"]);
  });

  test("a request that waits, is answered with a denial, or expires is not told so", async () => {
    const answer = async (
      sessionId: string,
      requestId: string,
      decision: "allow" | "deny",
    ) => {
      const service = createPendingRequestService({
        authorization: databasePolicy(db),
        store: createPostgresPendingRequests(db),
      });
      try {
        await service.answer(owner, sessionId, {
          idempotencyKey: crypto.randomUUID(),
          body: { request_id: requestId, kind: "permission", decision },
        });
        return "answered";
      } catch (error) {
        if (error instanceof SessionServiceError) return error.code;
        throw error;
      }
    };
    // A denial stops the turn, which asks nothing after it: a session each.
    const denied = await asking(false);
    expect(await denied.register(denied.gateway, "toolu_denied")).toMatchObject(
      { request_id: "toolu_denied" },
    );
    expect(await answer(denied.sessionId, "toolu_denied", "deny")).toBe(
      "answered",
    );
    const expired = await asking(false);
    expect(
      await expired.register(expired.gateway, "toolu_expired"),
    ).toMatchObject({ request_id: "toolu_expired" });
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(pendingRequests.requestId, "toolu_expired"));
    expect(await answer(expired.sessionId, "toolu_expired", "allow")).toBe(
      "REQUEST_EXPIRED",
    );
    for (const { sessionId } of [denied, expired]) {
      expect(await noApproverEvents(sessionId)).toEqual([]);
      expect(await noticeRows(sessionId)).toEqual([]);
      expect(
        await db
          .select({ key: slackOutbox.dedupeKey })
          .from(slackOutbox)
          .where(eq(slackOutbox.sessionId, sessionId)),
      ).toEqual([]);
    }
  });
});

describe("noteNoApprover in a session's Slack thread", () => {
  const CHANNEL = "C0PRIV";
  const THREAD = "1700000000.000200";

  /** One session of an agent installed in Slack, its release in `language`. */
  async function world(language: string | null, thread = true) {
    // The rows seeded here are not what is under test; skip their keys.
    await client.exec("SET session_replication_role = replica");
    const workspaceId = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    const teamId = crypto.randomUUID();
    const releaseId = `rel-${crypto.randomUUID()}`;
    const sessionId = crypto.randomUUID();
    const appRowId = crypto.randomUUID();
    const installationId = crypto.randomUUID();
    const appId = `A${appRowId.slice(0, 8).toUpperCase()}`;
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId, name: "managers" });
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId: crypto.randomUUID(),
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: language === null ? {} : { language },
      effectiveTools: { tools: [], mcp: [] },
    });
    await db.insert(slackApps).values({
      id: appRowId,
      workspaceId,
      kind: "agent",
      agentId,
      state: "created",
      appId,
      clientId: `1.${appRowId.slice(0, 8)}`,
      redirectUrl: "https://example.invalid/slack/callback",
      eventsState: "verified",
    });
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId,
      teamId: "T1",
      status: "verified",
      botUserId: "UBOT",
      verifiedAt: new Date(),
    });
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner-no-approver",
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      workspaceId,
      ...sessionPinColumns(),
      agentReleaseId: releaseId,
    });
    let linkId: string | null = null;
    if (thread) {
      linkId = crypto.randomUUID();
      await db.insert(sessionLinks).values({
        id: linkId,
        workspaceId,
        ownerId: "owner-no-approver",
        sessionId,
        installationId,
        surfaceBindingId: crypto.randomUUID(),
        surfaceRef: `slack:T1:${CHANNEL}:${THREAD}`,
        channelId: CHANNEL,
        threadId: THREAD,
        openedByTs: THREAD,
        agentId,
        releaseId,
        role: "primary",
        muted: false,
        createdBy: null,
      });
    }
    const note = (requestId: string, place: "private_channel" | "scheduled") =>
      db.transaction((tx) =>
        noteNoApprover(tx, slackSessionThreadNotices, {
          sessionId,
          attemptId: "att_1",
          turnRowId: 1,
          requestId,
          place,
          now: new Date(),
        }),
      );
    const outbox = () =>
      db.select().from(slackOutbox).where(eq(slackOutbox.sessionId, sessionId));
    return { sessionId, linkId, note, outbox };
  }

  for (const language of ["ko", "en", "ja"] as const) {
    test(`says it once in the thread in the card's language (${language}), by where it was asked`, async () => {
      const w = await world(language);
      expect(await w.note("toolu_channel", "private_channel")).toBe(true);
      expect(await w.note("toolu_channel", "private_channel")).toBe(false);
      expect(await w.note("toolu_admin", "scheduled")).toBe(true);
      const rows = await w.outbox();
      const byKey = Object.fromEntries(
        rows.map((row) => [row.dedupeKey, row] as const),
      );
      expect(Object.keys(byKey).sort()).toEqual([
        `no_approver:${w.linkId}:toolu_admin`,
        `no_approver:${w.linkId}:toolu_channel`,
      ]);
      const channel = byKey[`no_approver:${w.linkId}:toolu_channel`];
      const admin = byKey[`no_approver:${w.linkId}:toolu_admin`];
      expect(channel?.body).toEqual({
        tells: "noApproverChannel",
        text: GOLDEN[language].noApproverChannel,
        locale: language,
      });
      expect(admin?.body).toEqual({
        tells: "noApprover",
        text: GOLDEN[language].noApprover,
        locale: language,
      });
      expect(channel).toMatchObject({
        kind: "failure_notice",
        channelId: CHANNEL,
        threadTs: THREAD,
        sessionLinkId: w.linkId,
        slackUserId: null,
      });
      expect(await noApproverEvents(w.sessionId)).toHaveLength(2);
    });
  }

  test("a card that follows the user, or names no language, is told in the product's default", async () => {
    for (const language of [null, "follow-user"]) {
      const w = await world(language);
      await w.note("toolu_default", "scheduled");
      expect((await w.outbox()).map((row) => row.body)).toEqual([
        {
          tells: "noApprover",
          text: GOLDEN[DEFAULT_USER_LOCALE].noApprover,
          locale: DEFAULT_USER_LOCALE,
        },
      ]);
    }
  });

  test("a session with no thread is told on its page alone", async () => {
    const w = await world("en", false);
    expect(await w.note("toolu_web", "scheduled")).toBe(true);
    expect(await w.outbox()).toEqual([]);
    expect(
      (await noApproverEvents(w.sessionId)).map((row) => row.payload),
    ).toEqual([
      {
        type: "system",
        subtype: "no_approver",
        request_id: "toolu_web",
        place: "scheduled",
      },
    ]);
  });
});
