// Test fixtures only: a session whose turn waits on a request, the people who
// may press its card, and what Slack said each of them is.
import { randomUUID } from "node:crypto";
import {
  INSTALLATION_SESSION_SCOPE_VALUES,
  type PostSessionAnswerRequest,
  type RegisterPendingRequest,
  SLACK_SURFACE_ACTION_VALUES,
  type SlackUserKind,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type Caller,
  createAuthorizationPolicy,
  createPendingRequestService,
  type LinkedSurfaceStanding,
  type SessionAccess,
  SessionServiceError,
  storedStandingOf,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createPostgresDecisionLog } from "../access-control/authz-decisions.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { createPostgresLinkedSlackAccountStore } from "../access-control/linked-slack-accounts.ts";
import { createPostgresSessionShareStore } from "../access-control/session-shares.ts";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import {
  agentUsage,
  linkedAccounts,
  sessions,
  slackInstallations,
} from "../schema.ts";
import type { AnswerPost } from "../sessions/index.ts";
import { slackPeopleKinds } from "../surface/schema-slack-people.ts";
import { joinFixtureTeam } from "./fixture-team.ts";
import { testWorkerGateway } from "./gateway.ts";
import { idOf, person } from "./people.ts";
import { claimLaunch, queuedSession, sampleAppCatalog } from "./sessions.ts";
import { makeFixtureRelease, releaseAgent, TEST_MODEL } from "./spec-pins.ts";

export type AskingWorld = {
  workspaceId: string;
  releaseId: string;
  installationId: string;
};

const TEAM = "T0ASKING";

/** A workspace with an agent anyone in it may use, and a Slack install. */
export async function askingWorld(db: Database): Promise<AskingWorld> {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  await db
    .insert(agentUsage)
    .values(await releaseAgent(db, releaseId))
    .onConflictDoNothing();
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    // An app is in a Slack team once, and a test may make more than one world.
    appId: `A${installationId.slice(0, 8).toUpperCase()}`,
    teamId: TEAM,
    botUserId: "U0BOT",
    status: "verified",
    verifiedAt: new Date(),
  });
  return { workspaceId, releaseId, installationId };
}

/** Someone in the workspace whose linked Slack account was told `kind`. */
export async function toldPerson(
  db: Database,
  world: AskingWorld,
  kind: SlackUserKind,
  role: WorkspaceRole = "owner",
): Promise<Caller> {
  const caller = await person(db, world.workspaceId, role);
  const userId = idOf(caller);
  const slackUserId = `U${userId.slice(0, 8).toUpperCase()}`;
  await joinFixtureTeam(db, world.workspaceId, userId);
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    userId,
    provider: "slack",
    externalTenant: TEAM,
    externalUserId: slackUserId,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  await db.insert(slackPeopleKinds).values({
    installationId: world.installationId,
    slackUserId,
    kind,
    seenAt: new Date(),
  });
  return caller;
}

export const QUESTION: RegisterPendingRequest["request"] = {
  kind: "question",
  questions: [
    {
      question_id: "q0",
      prompt: "Which environment?",
      options: [
        { option_id: "q0o0", label: "staging" },
        { option_id: "q0o1", label: "production" },
      ],
      multi_select: false,
      allow_free_text: true,
    },
  ],
};
export const PERMISSION: RegisterPendingRequest["request"] = {
  kind: "permission",
  tool: "Bash",
  input: { command: "git status" },
  remember_offer: [{ tool_name: "Bash", rule_content: "git status:*" }],
};

/** A session `by` started, its first turn waiting on `request`. */
export async function askingSession(
  db: Database,
  world: AskingWorld,
  by: Caller,
  request: RegisterPendingRequest["request"],
  carries?: Parameters<typeof claimLaunch>[3],
) {
  const sessionId = await queuedSession(db, {
    principal: by,
    callerSubject: by.subject,
    agentReleaseId: world.releaseId,
    repository: "none",
  });
  return { sessionId, ...(await asks(db, sessionId, request, carries)) };
}

/** The session's next turn, taken by a worker, waits on `request`. */
export async function asks(
  db: Database,
  sessionId: string,
  request: RegisterPendingRequest["request"],
  carries?: Parameters<typeof claimLaunch>[3],
) {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    authorization: createAuthorizationPolicy(),
    pending: createPostgresWorkerPendingStore(db),
  });
  const { worker } = await claimLaunch(db, gateway, sessionId, carries);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: next.input.turn_id,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request,
  });
  return { requestId, attemptId: worker.scope.attempt_id };
}

/** Puts the session in `caller`'s own list, so its refusals name a reason. */
export const seenBy = (db: Database, sessionId: string, caller: Caller) =>
  db
    .update(sessions)
    .set({ createdByUserId: idOf(caller) })
    .where(eq(sessions.id, sessionId));

/** `caller` as a press of a card in the agent's Slack channel comes in. */
export async function onSlack(
  db: Database,
  world: AskingWorld,
  caller: Caller,
  kind: SlackUserKind,
): Promise<Caller> {
  const { agentId } = await releaseAgent(db, world.releaseId);
  const userId = idOf(caller);
  const [linked] = await db
    .select({ id: linkedAccounts.id, revision: linkedAccounts.revision })
    .from(linkedAccounts)
    .where(eq(linkedAccounts.userId, userId));
  if (!linked) throw new Error("no linked account");
  return {
    ownerId: world.workspaceId,
    actor: {
      principal: { kind: "installation", id: world.installationId },
      userId,
      workspaceId: world.workspaceId,
      apiKeyId: null,
      agentId,
      linkedAccount: linked,
      slackUserKind: kind,
    },
    subject: {
      principal: {
        kind: "installation",
        id: world.installationId,
        owner_id: world.workspaceId,
        workspace_id: world.workspaceId,
        scopes: [...INSTALLATION_SESSION_SCOPE_VALUES],
      },
      actor_user_id: userId,
      linked_account: linked,
      surface: {
        kind: "slack",
        slack_user_kind: kind,
        agent_id: agentId,
        channel_id: "C0ASKING",
        ceiling: {
          actions: [...SLACK_SURFACE_ACTION_VALUES],
          disclosure: "full",
        },
      },
    },
    requestId: randomUUID(),
  };
}

/**
 * The answer as the web sends it, judged as the control host composes the
 * policy, with the workspace's guests let in unless `admitted` is false.
 * "ok", or the refusal's code and reason.
 */
export async function answerAs(
  db: Database,
  caller: Caller,
  sessionId: string,
  body: PostSessionAnswerRequest,
  options: {
    admitted?: boolean;
    /** What the policy reads of the presser, when the write reads another. */
    judgedAs?: LinkedSurfaceStanding;
    sessions?: (stored: SessionAccess) => SessionAccess;
    /** The Slack posts a reply in the thread was written in, and its key. */
    reply?: { posts: readonly AnswerPost[]; idempotencyKey: string };
  } = {},
): Promise<string> {
  const stored = createPostgresSessionShareStore(db);
  const accounts = createPostgresLinkedSlackAccountStore(db);
  const service = createPendingRequestService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      sessions: options.sessions?.(stored) ?? stored,
      slackGuests: { enabled: async () => options.admitted ?? true },
      linkedSlack: {
        kindOf: async ({ workspaceId, userId }) =>
          options.judgedAs ??
          storedStandingOf(await accounts.accountsOf(workspaceId, userId)),
      },
      decisions: createPostgresDecisionLog(db),
    }),
    store: createPostgresPendingRequests(db),
  });
  try {
    await service.answer(caller, sessionId, {
      idempotencyKey: randomUUID(),
      ...options.reply,
      body,
    });
    return "ok";
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    const { reason_code } = (error.details ?? {}) as { reason_code?: string };
    return `${error.code}:${reason_code}`;
  }
}
