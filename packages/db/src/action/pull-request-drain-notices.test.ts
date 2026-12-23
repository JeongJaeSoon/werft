import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ReceiptActor } from "@werft-ai/contracts";
import {
  AGENT_DELETED_REFUSAL,
  type PullRequestDrainOutcome,
  type PullRequestDrainStore,
  type PushOutcome,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresPullRequestDrain,
  createPostgresPushRequests,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  pushRequests,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
} from "../schema.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { testPolicyApproval } from "../testing/push-approval.ts";
import {
  createPullRequestDrainWith,
  type PullRequestDrainNotices,
} from "./pull-request-drain.ts";

// Whether the thread already heard of a pull request is the surface's
// question, which the drain is handed. These pin where the drain asks it, how
// often, what it does with each answer, and that the drain the package gives
// asks the real question.

const OWNER = "owner-drain-notices";
const URL = "https://github.com/acme/app/pull/7";
const HUMAN: ReceiptActor = {
  principal: { kind: "api_key", id: "key-approver" },
  actor_user_id: null,
  agent_id: null,
};

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // The workspace, agent, release and people the rows name are not under
  // test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const commit = () => randomBytes(20).toString("hex");

/** A session with a live primary Slack thread. */
async function threadedSession(): Promise<string> {
  const sessionId = randomUUID();
  const workspaceId = randomUUID();
  const appRowId = randomUUID();
  const installationId = randomUUID();
  const appId = `A${appRowId.slice(0, 8).toUpperCase()}`;
  const agentId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: OWNER,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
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
    teamId: `T${appRowId.slice(0, 8)}`,
  });
  await db.insert(sessionLinks).values({
    id: randomUUID(),
    workspaceId,
    ownerId: OWNER,
    sessionId,
    installationId,
    surfaceBindingId: randomUUID(),
    surfaceRef: "C1",
    channelId: "C1",
    threadId: "1730000000.000100",
    openedByTs: "1730000000.000100",
    agentId,
    releaseId: "rel-1",
    createdBy: randomUUID(),
  });
  return sessionId;
}

/** A pushed request of the actions flow, its pull request stage due. */
async function pushed(
  sessionId: string,
  gitCommit: string,
  outcome?: PushOutcome,
): Promise<string> {
  const pushes = createPostgresPushRequests(db);
  const created = await pushes.create({
    ownerId: OWNER,
    sessionId,
    actor: HUMAN,
    requestId: null,
    idempotencyKey: `k-${randomUUID()}`,
    payloadHash: "h",
    repositoryId: "app",
    repositoryBinding: "sha256:binding",
    checkpointRevision: 1,
    gitCommit,
    policyApproval: testPolicyApproval,
    policyFields: {},
  });
  if (created.outcome !== "written") throw new Error("not written");
  const id = created.request.id;
  await db
    .update(pushRequests)
    .set({ flow: "actions", pullRequestIntent: { title: "Add the thing" } })
    .where(eq(pushRequests.id, id));
  const job = await pushes.claimNextApproved(60_000);
  if (job?.id !== id) throw new Error("claimed another request");
  await pushes.finish(
    job,
    outcome ?? {
      state: "pushed",
      remoteUrl: "https://github.com/acme/app.git",
      remoteRef: `refs/heads/agent/${sessionId}`,
      previousCommit: null,
    },
  );
  return id;
}

test("an approved push refused for the agent's deletion keeps that as its error and its pull request's", async () => {
  const id = await pushed(await threadedSession(), commit(), {
    state: "failed",
    refusal: "github_refused",
    reasonCode: "agent_deleted",
  });
  const [row] = await db
    .select({
      pushError: pushRequests.pushError,
      prState: pushRequests.prState,
      prError: pushRequests.prError,
    })
    .from(pushRequests)
    .where(eq(pushRequests.id, id));
  expect(row).toMatchObject({
    pushError: { message: AGENT_DELETED_REFUSAL },
    prState: "cancelled",
    prError: "agent_deleted",
  });
});

const opened = (
  sessionId: string,
  gitCommit: string,
): PullRequestDrainOutcome => ({
  kind: "opened",
  pullRequest: {
    number: 7,
    url: URL,
    head: `agent/${sessionId}`,
    base: "main",
    headSha: gitCommit,
    title: "Add the thing",
    created: true,
  },
});

/** Claims request `id` and settles it with `outcome`. */
async function settle(
  drain: PullRequestDrainStore,
  id: string,
  outcome: PullRequestDrainOutcome,
): Promise<void> {
  const job = await drain.claimNextDue(60_000);
  if (job?.id !== id) throw new Error("claimed another request");
  expect(await drain.settle(job, outcome)).toEqual({ result: "settled" });
}

/** The pull request results the session's thread was told, oldest key first. */
async function told(sessionId: string): Promise<string[]> {
  const rows = await db
    .select({ key: slackOutbox.dedupeKey })
    .from(slackOutbox)
    .where(eq(slackOutbox.sessionId, sessionId))
    .orderBy(asc(slackOutbox.dedupeKey));
  return rows
    .map((row) => row.key ?? "")
    .filter((key) => !key.endsWith(":pushed"));
}

/** A drain whose question answers `answer`, and the calls it got. */
function askingDrain(answer: boolean) {
  const calls: {
    inTransaction: boolean;
    sessionId: string;
    linkUrl: string;
  }[] = [];
  const notices: PullRequestDrainNotices = {
    async noticeSent(tx, input) {
      calls.push({ inTransaction: tx !== db, ...input });
      return answer;
    },
    enqueueActionNotice: slackSessionThreadNotices.enqueueActionNotice,
  };
  return { drain: createPullRequestDrainWith(db, notices), calls };
}

describe("the pull request drain asks whether the thread heard of the pull request", () => {
  test("an opened pull request asks once, in the settle's transaction, with the session and the link; heard says updated", async () => {
    const sessionId = await threadedSession();
    const gitCommit = commit();
    const id = await pushed(sessionId, gitCommit);
    const { drain, calls } = askingDrain(true);
    await settle(drain, id, opened(sessionId, gitCommit));
    expect(calls).toEqual([{ inTransaction: true, sessionId, linkUrl: URL }]);
    expect(await told(sessionId)).toEqual([`action:${id}:pr_updated`]);
  });

  test("an opened pull request the thread did not hear of says opened", async () => {
    const sessionId = await threadedSession();
    const gitCommit = commit();
    const id = await pushed(sessionId, gitCommit);
    const { drain, calls } = askingDrain(false);
    await settle(drain, id, opened(sessionId, gitCommit));
    expect(calls).toEqual([{ inTransaction: true, sessionId, linkUrl: URL }]);
    expect(await told(sessionId)).toEqual([`action:${id}:opened`]);
  });

  test("a retry and a stop do not ask", async () => {
    const { drain, calls } = askingDrain(true);
    // Each in a session of its own: the retried stage stays due.
    const retried = await pushed(await threadedSession(), commit());
    await settle(drain, retried, {
      kind: "retry",
      error: "lookup_failed",
      delayMs: 3_600_000,
    });
    const stopped = await pushed(await threadedSession(), commit());
    await settle(drain, stopped, {
      kind: "stop",
      stage: "failed",
      error: "github_refused",
    });
    expect(calls).toEqual([]);
  });
});

describe("the drain the package gives asks the surface's question", () => {
  test("a pull request whose opening notice Slack took is told as updated", async () => {
    const sessionId = await threadedSession();
    const drain = createPostgresPullRequestDrain(db);
    const first = commit();
    const firstId = await pushed(sessionId, first);
    await settle(drain, firstId, opened(sessionId, first));
    await db
      .update(slackOutbox)
      .set({ status: "sent", slackTs: "1730000000.000200" })
      .where(eq(slackOutbox.dedupeKey, `action:${firstId}:opened`));
    const second = commit();
    const secondId = await pushed(sessionId, second);
    await settle(drain, secondId, opened(sessionId, second));
    expect(await told(sessionId)).toEqual(
      [`action:${firstId}:opened`, `action:${secondId}:pr_updated`].sort(),
    );
  });

  test("a pull request whose opening notice is pending or uncertain is told as opened again", async () => {
    for (const status of ["pending", "uncertain"] as const) {
      const sessionId = await threadedSession();
      const drain = createPostgresPullRequestDrain(db);
      const first = commit();
      const firstId = await pushed(sessionId, first);
      await settle(drain, firstId, opened(sessionId, first));
      await db
        .update(slackOutbox)
        .set({ status })
        .where(eq(slackOutbox.dedupeKey, `action:${firstId}:opened`));
      const second = commit();
      const secondId = await pushed(sessionId, second);
      await settle(drain, secondId, opened(sessionId, second));
      expect(await told(sessionId)).toEqual(
        [`action:${firstId}:opened`, `action:${secondId}:opened`].sort(),
      );
    }
  });
});
