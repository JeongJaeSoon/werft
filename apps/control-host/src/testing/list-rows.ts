// Test fixtures only.
import { randomUUID } from "node:crypto";
import {
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  parseSessionId,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresAgentBudgetStore,
  createPostgresAgentGitHubStore,
  createPostgresAgentStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresConsoleChanges,
  createPostgresRoutineStore,
  createPostgresSessionReader,
  createPostgresSurfaceBindingStore,
  createPostgresTeamTalkReadStore,
  type Database,
} from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { routineInput } from "@werft-ai/db/testing/routines";
import { sessionPinColumns } from "@werft-ai/db/testing/spec-pins";
import { testBox } from "@werft-ai/db/testing/web-address-key";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type Caller,
  callerFor,
  channelNameGate,
  createAgentBudgetService,
  createAgentService,
  createConsoleChanges,
  createRoutineService,
  createSessionService,
  type SecretStore,
  type SurfaceAppStore,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { wireAuthorization } from "../wiring/authorization.ts";
import { slackStartChannels } from "../wiring/slack-start-channels.ts";
import { wireInbox } from "../wiring/waits.ts";
import { TEST_RUNTIMES, testCatalog } from "./catalog.ts";
import { agentOfRelease, workspaceRelease } from "./releases.ts";

export const SLACK_USER = (userId: string) =>
  `U${userId.replaceAll("-", "").toUpperCase()}`;

export const asReplica = async (db: Database, run: () => Promise<unknown>) => {
  await db.execute(sql`SET session_replication_role = replica`);
  try {
    await run();
  } finally {
    await db.execute(sql`SET session_replication_role = DEFAULT`);
  }
};

export type ListRows = Awaited<ReturnType<typeof listRows>>;

/**
 * A workspace whose every list is `rows` long for its owner: that many agents,
 * each with its own Slack app, a private channel and a session asked in it with
 * an open request, and as many routines of the first agent, each in a private
 * channel of its own.
 */
export async function listRows(db: Database, rows: number) {
  const workspaceId = randomUUID();
  const team = `T${workspaceId.slice(0, 8).toUpperCase()}`;
  const agents: { agentId: string; releaseId: string; install: string }[] = [];
  for (let n = 0; n < rows; n += 1) {
    const { releaseId } = await workspaceRelease(db, { workspaceId });
    const agentId = await agentOfRelease(db, releaseId);
    await db
      .update(schema.agents)
      .set({ activeReleaseId: releaseId })
      .where(eq(schema.agents.id, agentId));
    agents.push({ agentId, releaseId, install: randomUUID() });
  }

  const person = async (role: WorkspaceRole, inTeam = true) => {
    const userId = randomUUID();
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: role,
    });
    await db.insert(schema.memberships).values({ workspaceId, userId, role });
    if (inTeam) await joinFixtureTeam(db, workspaceId, userId);
    await db.insert(schema.linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId,
      provider: "slack",
      externalTenant: team,
      externalUserId: SLACK_USER(userId),
      verifiedVia: "slack_oidc",
      verifiedAt: sql`now()`,
    });
    return userId;
  };
  const owner = await person("owner");

  const channels = agents.map((agent, n) => ({
    ...agent,
    channelId: `C0${n}`,
    bindingId: randomUUID(),
    conversationId: randomUUID(),
    sessionId: parseSessionId(randomUUID()),
  }));
  await db.insert(schema.slackInstallations).values(
    agents.map(({ install }) => ({
      id: install,
      workspaceId,
      appId: `A${install.slice(0, 8).toUpperCase()}`,
      teamId: team,
      botUserId: `B${install.slice(0, 8).toUpperCase()}`,
      status: "verified" as const,
      verifiedAt: sql`now() - interval '1 hour'`,
    })),
  );
  await db.insert(schema.agentIdentities).values(
    agents.map(({ agentId, install }) => ({
      id: randomUUID(),
      workspaceId,
      agentId,
      provider: "slack_bot" as const,
      installationId: install,
      externalPrincipalId: `B${install.slice(0, 8).toUpperCase()}`,
      credentialRef: `slack_app:${install}/slack_bot_token`,
      status: "active" as const,
    })),
  );
  const [first] = agents as [(typeof agents)[number]];
  const routineChannels = agents.map((_, n) => ({
    ...first,
    channelId: `C1${n}`,
    bindingId: randomUUID(),
  }));
  const bound = [...channels, ...routineChannels];
  await db.insert(schema.surfaceBindings).values(
    bound.map(({ agentId, install, channelId, bindingId }) => ({
      id: bindingId,
      workspaceId,
      agentId,
      surface: "slack" as const,
      installationId: install,
      externalSurfaceId: channelId,
      surfaceKind: "private_channel" as const,
      mode: "on" as const,
      ceilingActions: [],
      ceilingDisclosure: "summary" as const,
    })),
  );
  await asReplica(db, async () => {
    await db.insert(schema.conversations).values(
      channels.map(({ conversationId, agentId, channelId }) => ({
        id: conversationId,
        workspaceId,
        agentId,
        kind: "channel" as const,
        teamId: team,
        channelId,
      })),
    );
    await db.insert(schema.sessions).values(
      channels.map((place) => ({
        id: place.sessionId,
        parentConversationId: place.conversationId,
        ownerId: workspaceId,
        repoUrl: "https://example.invalid/app.git",
        branch: "main",
        repositoryId: "app",
        checkpointRevision: 1,
        workspaceId,
        ...sessionPinColumns(),
        agentReleaseId: place.releaseId,
        createdByUserId: owner,
        channel: "slack" as const,
        admissionState: "paused" as const,
        pauseReason: "awaiting_input" as const,
      })),
    );
    await db.insert(schema.sessionShares).values(
      channels.map(({ sessionId }) => ({
        sessionId,
        ownerId: workspaceId,
        workspaceId,
        scope: "private_channel" as const,
      })),
    );
    await db.insert(schema.attempts).values(
      channels.map(({ sessionId }) => ({
        id: `att-${sessionId}`,
        sessionId,
        executionId: `exec-${sessionId}`,
        leaseEpoch: 0,
        executionGeneration: 0,
        authRevision: 0,
        state: "exited" as const,
        leaseExpiresAt: new Date(0),
      })),
    );
  });
  /** One more turn of `sessionId` with a request open on it. */
  const ask = async (
    { sessionId, channelId }: { sessionId: string; channelId: string },
    sequence: number,
  ) => {
    await asReplica(db, async () => {
      const [turn] = await db
        .insert(schema.turns)
        .values({
          sessionId: parseSessionId(sessionId),
          sequence,
          message: "deploy it",
          status: "interrupted" as const,
          attemptId: `att-${sessionId}`,
          channel: "slack" as const,
          requesterKind: "user" as const,
          requesterId: owner,
          slackMessage: {
            team_id: team,
            channel_id: channelId,
            ts: "100.1",
            thread_ts: "100.1",
            permalink: null,
          },
        })
        .returning({ id: schema.turns.id });
      const at = new Date(Date.now() - 60_000 + sequence);
      await db.insert(schema.pendingRequests).values({
        requestId: `req_${randomUUID()}`,
        sessionId: parseSessionId(sessionId),
        turnId: turn?.id as number,
        attemptId: `att-${sessionId}`,
        kind: "permission",
        payload: {},
        inputHash: "a".repeat(64),
        createdAt: at,
        expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
        parkAt: at,
        parkedAt: at,
      });
    });
  };
  for (const place of channels) await ask(place, 1);
  for (const { agentId, install, channelId } of routineChannels) {
    await createPostgresRoutineStore(db).create(
      routineInput(
        {
          workspaceId,
          agentId,
          installationId: install,
          sessionId: "",
        },
        { channelId, createdByUserId: owner },
      ),
    );
  }
  return {
    workspaceId,
    agents,
    channels,
    owner,
    person,
    ask,
    /** Slack's members of every channel are `userIds`, read just now. */
    async members(userIds: readonly string[]) {
      await db
        .insert(schema.slackPeopleKinds)
        .values(
          userIds.map((userId) => ({
            installationId: first.install,
            slackUserId: SLACK_USER(userId),
            kind: "member" as const,
            seenAt: sql`now()`,
          })),
        )
        .onConflictDoNothing();
      await db
        .insert(schema.slackChannelMemberCache)
        .values(
          bound.map(({ install, channelId }) => ({
            installationId: install,
            channelId,
            memberIds: userIds.map(SLACK_USER),
            fetchedAt: sql`now()`,
          })),
        )
        .onConflictDoUpdate({
          target: [
            schema.slackChannelMemberCache.installationId,
            schema.slackChannelMemberCache.channelId,
          ],
          set: { memberIds: sql`excluded.member_ids`, fetchedAt: sql`now()` },
        });
    },
    /** What every open request asks. */
    async asks(what: keyof typeof REQUESTS) {
      await db.execute(sql`
        UPDATE pending_requests SET payload = ${JSON.stringify(REQUESTS[what](first.agentId))}::jsonb
        WHERE session_id IN (SELECT id FROM sessions WHERE workspace_id = ${workspaceId}::uuid)`);
    },
  };
}

const permission = (tool: string, input: unknown, more = {}) => ({
  kind: "permission",
  tool,
  input,
  ...more,
});

/** A stored request of each sort a list reads something more for. */
const REQUESTS = {
  command: () =>
    permission(
      "Bash",
      { command: "ls" },
      { remember_offer: [{ tool_name: "Bash", rule_content: "ls" }] },
    ),
  github: () =>
    permission("mcp__github__comment_pull_request", { number: 1, body: "ok" }),
  hand_off: (agentId: string) =>
    permission(CONFIRMED_HAND_OFF_REQUEST_TOOL, {
      agent_id: agentId,
      title: "Sales",
      request: "Add up.",
    }),
  confirm: () =>
    permission(
      "mcp__drive__trash",
      {},
      {
        confirm: {
          server: "drive",
          message: "Move it?",
          options: [
            { value: "ALLOW_ONCE", label: "Once" },
            { value: "ALWAYS", label: "Always" },
          ],
          key: "confirm",
          field: "choice",
          state_sha256: null,
          contents: [],
          account: { owner: "workspace" },
          mark: "m",
          google: false,
          call_sha256: "a".repeat(64),
        },
      },
    ),
};
export const REQUEST_SORTS = Object.keys(REQUESTS) as (keyof typeof REQUESTS)[];

export const webCaller = (
  workspaceId: string,
  userId: string,
  role: WorkspaceRole = "owner",
): Caller =>
  callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );

const unused = async () => {
  throw new Error("not asked here");
};

/** The api's own lists over `db`, wired as the api wires them. */
export function listServices(
  db: Database,
  slack: () => Response = () => new Response(null, { status: 503 }),
) {
  const logger = new StructuredLogger({ sinks: [new MemoryLogSink()] });
  const apps = {
    findForAgent: async () => ({ id: randomUUID() }),
  } as unknown as SurfaceAppStore;
  const secrets = () =>
    ({ get: async () => randomUUID() }) as unknown as SecretStore;
  const { authorization, channelMembers } = wireAuthorization({
    db,
    apiUrl: "http://slack.invalid/api/",
    fetch: (async () => slack()) as unknown as typeof fetch,
    appStore: apps,
    secrets,
    logger,
  });
  const startChannels = slackStartChannels({
    api: {
      channelNamed: async (_token: string, channelId: string) => ({
        name: `name-${channelId}`,
        isPrivate: true,
      }),
    } as never,
    appStore: apps,
    secrets,
    members: channelMembers,
    logger,
  });
  const agentStore = createPostgresAgentStore(db);
  return {
    authorization,
    channelMembers,
    ...wireInbox({ db, secretKey: testBox }, authorization),
    sessions: createSessionService({
      authorization,
      reader: createPostgresSessionReader(db),
      catalog: testCatalog(),
      slackChannels: startChannels,
    } as never),
    console: createConsoleChanges({
      authorization,
      reader: createPostgresConsoleChanges(db),
    }),
    budgets: createAgentBudgetService({
      authorization,
      store: createPostgresAgentBudgetStore(db),
    }),
    agents: createAgentService({
      authorization,
      store: agentStore,
      catalog: testCatalog(),
      runtimes: TEST_RUNTIMES,
    }),
    routines: createRoutineService({
      authorization,
      store: createPostgresRoutineStore(db),
      bindings: createPostgresSurfaceBindingStore(db),
      github: createPostgresAgentGitHubStore(db),
      workspaceMcp: createPostgresAgentWorkspaceMcpStore(db),
      members: channelMembers,
      channelNames: channelNameGate(startChannels),
      threads: { find: unused },
      sharingOf: unused,
      guestsIn: unused,
      watchChannel: unused,
      runs: {
        placeOf: unused,
        talkPlaceOf: unused,
        watched: unused,
        packageUpdates: unused,
      },
      teamTalk: createPostgresTeamTalkReadStore(db).teamTalk,
      budgets: createPostgresAgentBudgetStore(db),
    }),
  };
}
