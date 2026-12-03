import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { parseUserId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  enqueueActionNotice,
  enqueueCallerLimitedNotice,
  enqueueNoApproverNotice,
} from "./access-control/action-notices.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  linkedAccounts,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  users,
  workspaces,
} from "./schema.ts";
import { SLACK_WAKE_CHANNEL } from "./slack-wake.ts";
import {
  enqueueApprovalWaitDm,
  enqueueApprovalWaitLine,
} from "./surface/approval-wait-notices.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { sessionPinColumns } from "./testing/spec-pins.ts";

/**
 * The lines other roles write to a session's Slack thread or to a person's
 * DM wake the Slack role's pass loop once, as the row goes in; a repeat the
 * dedupe key skips wakes no one.
 */

const TEAM = "T0WAKE";
const CHANNEL = "C0WAKE";
const THREAD = "1700000000.000300";
const SLACK_USER = "U0WAKE";

let client: PGlite;
let db: Database;
let woken: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  woken = [];
  await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
    woken.push(payload);
  });
});

afterEach(async () => {
  await client.close();
});

/** A session of an agent installed in Slack, with its thread and a person linked there. */
async function world() {
  // The rows seeded here are not what is under test; skip their keys.
  await client.exec("SET session_replication_role = replica");
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const installationId = crypto.randomUUID();
  const appRowId = crypto.randomUUID();
  const appId = `A${appRowId.slice(0, 8).toUpperCase()}`;
  const userId = parseUserId(crypto.randomUUID());
  const linkedAccountId = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `a-${agentId.slice(0, 8)}`,
    name: "agent",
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
    teamId: TEAM,
    status: "verified",
    botUserId: "UBOT",
    verifiedAt: new Date(),
  });
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  await db.insert(linkedAccounts).values({
    id: linkedAccountId,
    workspaceId,
    userId,
    provider: "slack",
    externalTenant: TEAM,
    externalUserId: SLACK_USER,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-notice-wakes",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    workspaceId,
    ...sessionPinColumns(),
  });
  await db.insert(sessionLinks).values({
    id: crypto.randomUUID(),
    workspaceId,
    ownerId: "owner-notice-wakes",
    sessionId,
    installationId,
    surfaceBindingId: crypto.randomUUID(),
    surfaceRef: `slack:${TEAM}:${CHANNEL}:${THREAD}`,
    channelId: CHANNEL,
    threadId: THREAD,
    openedByTs: THREAD,
    agentId,
    releaseId: `rel-${agentId}`,
    role: "primary",
    muted: false,
    createdBy: null,
  });
  return {
    workspaceId,
    agentId,
    sessionId,
    installationId,
    userId,
    linkedAccountId,
  };
}

type World = Awaited<ReturnType<typeof world>>;

const waitNotice = (w: World) => ({
  sessionId: w.sessionId,
  turnRowId: 1,
  stage: "parked" as const,
  recipient: { userId: w.userId, as: "requester" as const },
  text: () => "waiting on your approval",
});

const WRITERS: Record<string, (tx: Database, w: World) => Promise<string>> = {
  "an action notice": (tx, w) =>
    enqueueActionNotice(tx, {
      sessionId: w.sessionId,
      pushRequestId: "push-1",
      notice: { result: "pushed", repository: "acme/app", branch: "main" },
    }),
  "a no-approver notice": (tx, w) =>
    enqueueNoApproverNotice(tx, {
      sessionId: w.sessionId,
      requestId: "req-1",
      text: "no one may answer this",
      locale: "en",
    }),
  "a caller-limited notice": (tx, w) =>
    enqueueCallerLimitedNotice(tx, {
      sessionId: w.sessionId,
      requesterAuth: {
        method: "slack_link",
        linked_account_id: w.linkedAccountId,
      },
      dimension: "tool",
      onceKey: "once-1",
    }),
  "an approval wait's thread line": (tx, w) =>
    enqueueApprovalWaitLine(tx, waitNotice(w)),
  "an approval wait's DM": (tx, w) =>
    enqueueApprovalWaitDm(tx, {
      ...waitNotice(w),
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      subject: { installationId: w.installationId, slackUserId: SLACK_USER },
    }),
};

describe("the Slack role's wake on a line another role writes", () => {
  for (const [name, writeLine] of Object.entries(WRITERS)) {
    test(`${name} written wakes it once; the same again writes nothing and wakes no one`, async () => {
      const w = await world();
      expect(await db.transaction((tx) => writeLine(tx, w))).toBe("enqueued");
      expect(await db.transaction((tx) => writeLine(tx, w))).toBe("duplicate");
      // PGlite hands notices over after the statement that committed them.
      await client.query("SELECT 1");
      expect(woken).toEqual(["outbox"]);
    });
  }
});
