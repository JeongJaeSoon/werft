// Test fixtures only: an agent bound to a Slack channel with a task proposal
// open in one of its threads, members whose Slack accounts link to them, and
// the API role's interactions wired over the database as the role wires them.
// Slack, the policy and the session service are stand-ins: the policy allows
// everything unless a test decides otherwise, and a created session is taken
// by the real acceptance, with Slack's part in it.
import { createHmac, randomUUID } from "node:crypto";
import {
  openSlackEventsGate,
  settleOneSlackCard,
} from "@werft-ai/chat-slack/testing/slack";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  type ConversationJudgmentId,
  type ConversationTopicId,
  type ConversationTurnId,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  type RoutineLocalTime,
  type RoutineTimeZone,
  SLACK_INTERACTION_ACTIONS,
  type SlackChannelSharing,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  agentGitHubSettings,
  agentReleases,
  createPostgresConversationStore,
  createPostgresLinkedAccountStore,
  createPostgresLookAroundPosts,
  createPostgresRoutineStore,
  createPostgresSessionUnitOfWork,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  createPostgresTaskProposalStore,
  type Database,
  githubWorkspaceSettings,
  linkedAccounts,
  lookAroundPostKey,
  lookAroundProposalKey,
  memberships,
  slackApps,
  slackInstallations,
  surfaceBindings,
  taskProposals,
  users,
} from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { makeFixtureRelease, TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { testBox } from "@werft-ai/db/testing/web-address-key";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AgentRecord,
  type Caller,
  deriveSessionTitle,
  type LookAroundTargetReader,
  type LookAroundTargetReading,
  type SecretStore,
  type SessionService,
  SessionServiceError,
  viewNoteSeals,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { createRowDelivery, drainSlackOutbox } from "../wiring/chat-slack.ts";
import {
  type SlackInteractionsStageDeps,
  wireSlackInteractions,
} from "../wiring/slack-api.ts";
import {
  consoleTaskProposalStart,
  slackReplyProposalStarter,
} from "../wiring/slack-proposal-start.ts";

const TEAM = "T0PRESS";
const CHANNEL = "C0PRESS";
const THREAD_TS = "1792800000.000100";
const SOURCE_TS = "1792800000.000200";
export const REPLY_TS = "1792800000.000400";
// Each stage's post its own message, in a database stages share.
let cards = 0;

export const PROPOSAL_DRAFT = {
  goal: "fix the flaky checkout test",
  doneWhen: "CI is green three runs in a row",
  repository: null,
};

/** What the task opened from the draft alone is asked. */
export const PROPOSAL_MESSAGE = `Your task, as a conversation proposed it and a person started it:\n<<<DATA\n| Goal: ${PROPOSAL_DRAFT.goal}\n| Done when: ${PROPOSAL_DRAFT.doneWhen}\nDATA>>>\n\nThis was offered to people in English. Write to them in English, unless your settings or your instructions name another language to answer in, or a person writes to you in another.`;

/** The one repository the stage's agent may use. */
export const PRESS_CATALOG = {
  repositories: {
    sandbox: {
      url: "https://github.com/acme/werft-sandbox.git",
      branch: "main",
      auth: { kind: "github_app" as const, registered: true },
    },
  },
};

/** What the proposal's post says. */
export const PROPOSAL_WORDS = "The checkout test is flaky. I can fix it.";

const allow = {
  outcome: "allow",
  reason_code: "role",
  effective_scopes: [],
  policy_version: "test",
} as unknown as AuthorizationDecision;

/**
 * The agent, its channel and the open proposal; `member` adds a person whose
 * Slack account links to them and answers the Slack user id they press as.
 */
export async function proposalPressStage(
  db: Database,
  /** The repository the proposal's draft names. */
  repository: string | null = null,
) {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, {
    workspaceId,
    // A card the agent store reads back, as a real agent's is.
    card: { capabilities: { tools: ["Read"], mcp: null, forbidden: [] } },
  });
  const [agent] = await db
    .select({ id: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (agent === undefined) throw new Error("no agent");
  const agentId = agent.id;
  await db.execute(
    sql`UPDATE agents SET conversation_rollout = 'on' WHERE id = ${agentId}::uuid`,
  );
  await db.insert(githubWorkspaceSettings).values({
    workspaceId,
    ceiling: GITHUB_CEILING_NONE,
    repositoryCeiling: {
      repository_ids: ["sandbox"],
      github_app_repositories: "listed",
    },
  });
  await db.insert(agentGitHubSettings).values({
    agentId,
    workspaceId,
    repositories: ["sandbox"],
    features: GITHUB_FEATURES_NONE,
    actionsAllow: [],
  });
  const installationId = randomUUID();
  const appId = `A${installationId.slice(0, 8).toUpperCase()}`;
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId,
    teamId: TEAM,
  });
  await db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: CHANNEL,
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  const conversations = createPostgresConversationStore(db);
  const conversation = await conversations.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
    teamId: TEAM,
    channelId: CHANNEL,
    threadTs: THREAD_TS,
  });
  const turnId = randomUUID() as ConversationTurnId;
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, decision, answer_text,
      ended_at, requester_kind, requester_id, sources, slack_installation_id)
    VALUES (${turnId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      ${conversation.id}::uuid, ${topic.id}::uuid, 'm2', 'decided',
      'propose_task', ${PROPOSAL_WORDS}, now(), 'agent', ${agentId},
      ${JSON.stringify({
        direct: [{ team_id: TEAM, channel_id: CHANNEL, ts: SOURCE_TS }],
        inherited: [],
      })}::jsonb, ${installationId}::uuid)`);
  const proposalId = randomUUID() as TaskProposalId;
  const opened = await createPostgresTaskProposalStore(db).openAtomic({
    proposalId,
    workspaceId,
    agentId,
    conversationId: conversation.id,
    topicId: topic.id as ConversationTopicId,
    turnId,
    sourceTs: SOURCE_TS,
    draft: { ...PROPOSAL_DRAFT, repository },
    openForMs: 24 * 60 * 60 * 1000,
    skip: () => null,
  });
  if (opened.outcome !== "opened") throw new Error(opened.outcome);
  // The agent's app, which a reply's start finds the install's app by.
  const slackAppId = randomUUID();
  await db.insert(slackApps).values({
    id: slackAppId,
    workspaceId,
    agentId,
    appId,
    clientId: "1.2",
    kind: "agent",
    state: "created",
    redirectUrl: "https://console.example/r",
  });
  // The proposal's post, sent as the card the presses come from.
  cards += 1;
  const cardTs = `${1792800000 + cards}.000300`;
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key,
      conversation_turn_id, status, slack_ts)
    VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      ${slackAppId}::uuid, ${installationId}::uuid, 'task_proposal',
      ${CHANNEL}, ${THREAD_TS}, ${JSON.stringify({
        text: PROPOSAL_WORDS,
        proposal_id: proposalId,
        locale: "en",
      })}::jsonb, ${`task_proposal:${turnId}`}, ${turnId}::uuid, 'sent',
      ${cardTs})`);

  /**
   * `link` is the member's Slack link: in the proposal's team and active
   * unless it says otherwise, none when null.
   */
  async function member(
    link: {
      team?: string;
      status?: "active" | "stale";
      provider?: "slack" | "github";
    } | null = {},
  ): Promise<{ userId: string; slackUserId: string }> {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "member",
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId, role: "member" });
    // Inside the agent, and managing none of it.
    await joinFixtureTeam(db, workspaceId, userId, "member");
    const slackUserId = `U${randomUUID().slice(0, 8).toUpperCase()}`;
    if (link === null) return { userId, slackUserId };
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId,
      provider: link.provider ?? "slack",
      externalTenant: link.team ?? TEAM,
      externalUserId: slackUserId,
      status: link.status ?? "active",
      verifiedVia: link.provider === "github" ? "github_oauth" : "slack_oidc",
      verifiedAt: new Date(),
    });
    return { userId, slackUserId };
  }

  return {
    workspaceId,
    agentId,
    releaseId,
    installationId,
    appId,
    slackAppId,
    proposalId,
    turnId,
    conversationId: conversation.id,
    topicId: topic.id as ConversationTopicId,
    cardTs,
    /** The thread the card is in; none for a card at the top of the channel. */
    threadTs: THREAD_TS as string | undefined,
    member,
  };
}

/** The ts Slack gives a look-around task's own post. */
export const START_POST_TS = "1792900000.000100";

/**
 * The stage, its presses going to a look-around run's card in its channel:
 * alone at the top, or one of two in the thread of the run's post.
 */
export async function lookAroundCardStage(
  db: Database,
  stage: ProposalPressStage,
  where: "alone" | "listed",
): Promise<ProposalPressStage> {
  const routines = createPostgresRoutineStore(db);
  const routine = await routines.create({
    id: randomUUID(),
    workspaceId: stage.workspaceId,
    agentId: stage.agentId,
    createdByUserId: null,
    name: "look around",
    instructions: "look around the repository",
    schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
    timeZone: "Asia/Seoul" as RoutineTimeZone,
    installationId: stage.installationId,
    channelId: CHANNEL,
    threadTs: null,
    runTokenMax: null,
    kind: "look_around",
    sources: [{ id: "src-issues", kind: "issues", repositoryId: randomUUID() }],
    nextRunAt: Date.now() - 60_000,
  });
  const claim = await routines.claim(
    ({ routine: due }) => ({
      start: due.nextRunAt ?? Date.now(),
      skipped: null,
      nextRunAt: (due.nextRunAt ?? Date.now()) + 86_400_000,
    }),
    { routineId: routine.id },
  );
  if (claim?.run == null) throw new Error("no run");
  const runId = claim.run.id;
  await db.execute(
    sql`UPDATE routine_runs SET state = 'ended', ended_at = now(), place_reads = '[]' WHERE id = ${runId}::uuid`,
  );
  const ids = where === "alone" ? [randomUUID()] : [randomUUID(), randomUUID()];
  for (const [n, id] of ids.entries()) {
    await db.execute(sql`
      INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
        routine_run_id, target_key, draft, state, opened_at, expires_at)
      VALUES (${id}::uuid, ${stage.workspaceId}::uuid, ${stage.agentId}::uuid,
        'look_around', ${runId}::uuid, ${`issue:${id}`},
        ${JSON.stringify({ ...PROPOSAL_DRAFT, offer: PROPOSAL_WORDS })}::jsonb, 'open',
        now() - interval '1 minute' + ${n} * interval '1 millisecond',
        now() + interval '1 day')`);
  }
  const sweep = () => createPostgresLookAroundPosts(db)(50);
  const sent = (key: string, ts: string) =>
    db.execute(
      sql`UPDATE slack_outbox SET status = 'sent', slack_ts = ${ts} WHERE dedupe_key = ${key}`,
    );
  await sweep();
  const listTs = "1792900000.000050";
  if (where === "listed") {
    await sent(lookAroundPostKey(runId), listTs);
    await sweep();
  }
  cards += 1;
  const cardTs = `${1792900000 + cards}.000300`;
  const [proposalId, ...others] = ids as [TaskProposalId, ...TaskProposalId[]];
  await sent(lookAroundProposalKey(proposalId), cardTs);
  for (const [n, other] of others.entries()) {
    await sent(lookAroundProposalKey(other), `${1792900000 + cards}.0004${n}0`);
  }
  return {
    ...stage,
    proposalId,
    cardTs,
    threadTs: where === "alone" ? undefined : listTs,
  };
}

export type ProposalPressStage = Awaited<ReturnType<typeof proposalPressStage>>;

/**
 * The interactions service `wireSlackInteractions` builds over `db`, with
 * what it was asked and told kept: sessions created, ephemeral lines, the
 * policy's requests, and the result each handled press logged.
 */
export function wiredProposalPresses(
  db: Database,
  stage: ProposalPressStage,
  /** The policy's answer to a request; allow by default. */
  decide: (
    request: AuthorizationRequest,
  ) => AuthorizationDecision | Promise<AuthorizationDecision> = () => allow,
) {
  const signingSecret = randomUUID();
  const { slackAppId } = stage;
  const sink = new MemoryLogSink();
  const created: { caller: unknown; input: unknown; sessionId: string }[] = [];
  const byKey = new Map<string, string>();
  /** The message each key's session was made with. */
  const askedUnder = new Map<string, string>();
  const ephemerals: { userId: string; text: string }[] = [];
  /** The name each of `ephemerals` went out under. */
  const ephemeralNames: (string | null)[] = [];
  /** The posts put up in the channel. */
  const posts: {
    channelId: string;
    threadTs: string;
    text: string;
    username?: string;
  }[] = [];
  let postAnswer = async (): Promise<object> => ({
    ok: true,
    ts: START_POST_TS,
  });
  /** Slack's answer to an ephemeral line while set, as to a non-member. */
  let ephemeralRefusal: Error | null = null;
  /** A look-around target as GitHub answers a press's read of it now. */
  let targetReading: LookAroundTargetReading = "unchecked";
  const targetReads: Parameters<LookAroundTargetReader>[] = [];
  /** Who Slack says shares a channel; null when it does not say. */
  let sharing: SlackChannelSharing | null = "internal";
  const sharingAsks: string[][] = [];
  /** Who Slack says is in a channel. */
  let guests: "absent" | "present" | "unknown" = "absent";
  /** What each window opened, and each change of it, showed. */
  const views: Record<string, unknown>[] = [];
  const asked: AuthorizationRequest[] = [];
  /** The requests of `asked` whose decision was not to be recorded. */
  const unrecorded: AuthorizationRequest[] = [];
  /** The thread's posts as Slack gives them now. */
  const thread: {
    ts: string;
    user?: string;
    botId?: string;
    text: string;
  }[] = [];
  /** What Slack says of a person who is no plain member of the team. */
  const people = new Map<string, Record<string, unknown>>();
  /** Slack's answer to every read of the thread while set. */
  let threadRefusal: Error | null = null;
  /** What the next session to be created is refused with, once. */
  let refuseNext: Error | null = null;
  /** The messages put into a session already there. */
  const appended: { sessionId: string; message: string }[] = [];
  /** Run at each read of the thread, before Slack answers it. */
  let beforeRead: () => Promise<void> = async () => {};
  /** Run once a session is made, before its maker is answered. */
  let afterCreate: () => Promise<void> = async () => {};
  const sessions = {
    async createSession(caller, input) {
      if (refuseNext !== null) {
        const error = refuseNext;
        refuseNext = null;
        throw error;
      }
      let sessionId = byKey.get(input.idempotencyKey);
      if (sessionId === undefined) {
        const accepted = await createPostgresSessionUnitOfWork(
          db,
        ).acceptInputAtomic({
          limits: { storageLimitBytes: 1e15 },
          principal: caller,
          callerSubject: caller.subject,
          channel: "slack",
          idempotencyKey: input.idempotencyKey,
          payloadHash: randomUUID(),
          agentReleaseId: stage.releaseId,
          model: TEST_MODEL,
          repository: "none",
          message: input.body.message,
          title: deriveSessionTitle(input.titleFrom ?? input.body.message),
          ...(input.shareScope && { shareScope: input.shareScope }),
          ...(input.parentConversationId && {
            parentConversationId: input.parentConversationId,
          }),
          ...(input.origin && { origin: input.origin }),
          ...(input.task && { task: input.task }),
        });
        if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
        sessionId = accepted.response.session_id;
        byKey.set(input.idempotencyKey, sessionId);
        askedUnder.set(input.idempotencyKey, input.body.message);
        created.push({ caller, input, sessionId });
        await afterCreate();
      } else if (askedUnder.get(input.idempotencyKey) !== input.body.message) {
        // As the session service answers another body under the same key.
        throw new SessionServiceError("IDEMPOTENCY_CONFLICT", "differs");
      }
      return { session_id: sessionId } as Awaited<
        ReturnType<SessionService["createSession"]>
      >;
    },
    listSessions: async () => ({ items: [], next_cursor: null }),
    appendMessage: async (_caller, sessionId, input) => {
      appended.push({ sessionId, message: input.body.message });
      return {} as Awaited<ReturnType<SessionService["appendMessage"]>>;
    },
    continueTurn: async () => {
      throw new Error("not a turn press");
    },
    continuePaused: async () => {
      throw new Error("not a press on paused work");
    },
    getSession: async () => {
      throw new Error("not a turn press");
    },
  } satisfies Partial<SessionService> as SlackInteractionsStageDeps["sessions"];
  const deps: SlackInteractionsStageDeps = {
    db,
    startChannels: { named: async () => null, botName: async () => null },
    secrets: () =>
      ({ get: async () => "bot-token-for-tests" }) as unknown as SecretStore,
    signingSecrets: {
      known: () => true,
      forAgent: async (agentId: string) =>
        agentId === stage.agentId
          ? {
              workspaceId: stage.workspaceId,
              slackAppId,
              appId: stage.appId,
              signingSecret,
            }
          : null,
    } as unknown as SlackInteractionsStageDeps["signingSecrets"],
    gate: openSlackEventsGate,
    botApi: {
      userInfo: async (_token: string, id: string) => ({
        id,
        team_id: TEAM,
        is_bot: false,
        deleted: false,
        ...people.get(id),
      }),
      channelSharing: async () => {
        if (sharing === null) throw new Error("no answer");
        return { sharing, organizations: [] };
      },
      botUserOf: async () => "U0BOT",
      openView: async (_token: string, opened: { view: never }) => {
        views.push(opened.view);
        return { viewId: "V0WINDOW" };
      },
      updateView: async (_token: string, changed: { view: never }) => {
        views.push(changed.view);
      },
      postEphemeral: async (
        _token: string,
        message: { userId: string; text: string; username?: string },
      ) => {
        if (ephemeralRefusal !== null) throw ephemeralRefusal;
        ephemerals.push({ userId: message.userId, text: message.text });
        ephemeralNames.push(message.username ?? null);
        return { httpStatus: 200, body: { ok: true } };
      },
      threadReplies: async (
        _token: string,
        ask: {
          oldest?: string;
          latest?: string;
          threadTs: string;
          limit: number;
          cursor?: string;
        },
      ) => {
        await beforeRead();
        if (threadRefusal !== null) throw threadRefusal;
        const from = Number(ask.cursor ?? 0);
        // The thread's first post comes with every page, whatever the range.
        const head = thread.filter((post) => post.ts === ask.threadTs);
        const within = thread.filter(
          (post) =>
            post.ts !== ask.threadTs &&
            (ask.oldest === undefined || post.ts >= ask.oldest) &&
            (ask.latest === undefined || post.ts <= ask.latest),
        );
        const next = from + ask.limit;
        return {
          messages: [...head, ...within.slice(from, next)],
          nextCursor: next < within.length ? String(next) : null,
        };
      },
    } as unknown as SlackInteractionsStageDeps["botApi"],
    viewSeals: viewNoteSeals(testBox),
    answerPress: async () => {},
    authorization: {
      authorize: async (
        request: AuthorizationRequest,
        options?: { record?: unknown },
      ) => {
        asked.push(request);
        if (options?.record === false) unrecorded.push(request);
        return decide(request);
      },
      refuse: async () => {
        throw new Error("no press here is refused before the policy");
      },
    } as unknown as SlackInteractionsStageDeps["authorization"],
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: stage.workspaceId,
        agentId: stage.agentId,
        identity: { id: randomUUID(), revision: 1 },
        installationId: stage.installationId,
        botUserId: "U0BOT",
        credentialRef: "slack-bot",
        allowedBotUserIds: [],
        werftBotUserIds: ["U0BOT"],
      }),
    } as unknown as SlackInteractionsStageDeps["agents"],
    bindings: createPostgresSurfaceBindingStore(db),
    channelMembers: {
      answerMembership: async () => "member",
      cachedMembership: async () => "member",
      forOneRead: () => ({ cachedMembership: async () => "member" }),
    },
    githubOAuth: { client: async () => null },
    sharing: {
      sharingOf: async (...at) => {
        sharingAsks.push(at);
        return sharing;
      },
    },
    guestsIn: async () => guests,
    pending: {} as SlackInteractionsStageDeps["pending"],
    sessions,
    catalog: PRESS_CATALOG,
    stops: {} as SlackInteractionsStageDeps["stops"],
    tasks: {} as SlackInteractionsStageDeps["tasks"],
    outbox: createPostgresSlackOutboxStore(db),
    consoleOrigin: "https://console.example",
    lookAroundTargets: async (scope, target) => {
      targetReads.push([scope, target]);
      return targetReading;
    },
    channelReads: {
      standing: async () => ({
        elsewhere: false,
        open: true,
        channels: [],
        found: null,
      }),
      codeChannels: { ofLink: async () => "yes" },
    },
    routineCards: {} as SlackInteractionsStageDeps["routineCards"],
    logger: new StructuredLogger({ sinks: [sink] }),
    agentSettings: {} as SlackInteractionsStageDeps["agentSettings"],
  };
  const service = wireSlackInteractions(deps);

  /**
   * The [Start] press of `slackUserId`, signed as Slack signs it: on the
   * stage's task proposal unless `card` names another card in its thread.
   */
  function press(
    slackUserId: string,
    card: { actionId: string; proposalId: string; ts: string } = {
      actionId: SLACK_INTERACTION_ACTIONS.proposalStart,
      proposalId: stage.proposalId,
      ts: stage.cardTs,
    },
  ) {
    const payload = {
      type: "block_actions",
      api_app_id: stage.appId,
      team: { id: TEAM },
      user: { id: slackUserId },
      channel: { id: CHANNEL },
      container: {
        type: "message",
        message_ts: card.ts,
        channel_id: CHANNEL,
      },
      message: { ts: card.ts, thread_ts: stage.threadTs },
      trigger_id: `trigger.${randomUUID()}`,
      actions: [
        {
          type: "button",
          action_id: card.actionId,
          value: JSON.stringify({ p: card.proposalId }),
        },
      ],
    };
    return send(payload);
  }

  /** `slackUserId`'s submit of the window last shown. */
  function submit(slackUserId: string) {
    const { callback_id, private_metadata, external_id } = views.at(-1) ?? {};
    return send({
      type: "view_submission",
      api_app_id: stage.appId,
      team: { id: TEAM },
      user: { id: slackUserId },
      view: {
        id: "V0WINDOW",
        callback_id,
        private_metadata,
        external_id,
        state: { values: {} },
      },
    });
  }

  function send(payload: object) {
    const body = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
    const at = Math.floor(Date.now() / 1000);
    return service.receive({
      agentId: stage.agentId,
      rawBody: new TextEncoder().encode(body),
      timestamp: String(at),
      signature: `v0=${createHmac("sha256", signingSecret)
        .update(`v0:${at}:${body}`)
        .digest("hex")}`,
    });
  }

  const handled = () =>
    sink.records
      .filter((record) => record.message === "Slack interaction handled")
      .map((record) => String(record.fields?.result));

  /** The results of the first `count` presses, once their work after the answer ran. */
  async function results(count: number): Promise<string[]> {
    const deadline = Date.now() + 20_000;
    while (handled().length < count) {
      if (Date.now() > deadline) {
        throw new Error(
          `presses not handled: ${JSON.stringify(sink.records.map((r) => r.message))}`,
        );
      }
      sendPosts();
      await Bun.sleep(10);
    }
    return handled().sort();
  }

  let passing: Promise<void> | null = null;
  /** A pass of the `slack` role's outbox, unless one is under way. */
  function sendPosts(): void {
    passing ??= slackOutboxPass().finally(() => {
      passing = null;
    });
  }
  /** `work`, with the outbox's posts going out while it waits for them. */
  const withPosts = async <T>(work: Promise<T>): Promise<T> => {
    const passes = setInterval(sendPosts, 10);
    try {
      return await work;
    } finally {
      clearInterval(passes);
    }
  };
  const slackOutboxPass = async () => {
    const slack = {
      postMessage: async (
        _token: string,
        message: { channelId: string; threadTs: string; text: string },
      ) => {
        posts.push(message);
        return { httpStatus: 200, body: await postAnswer() };
      },
    } as unknown as Parameters<typeof drainSlackOutbox>[0]["slack"];
    const botToken = async () => "bot-token-for-tests";
    await drainSlackOutbox({
      outbox: createPostgresSlackOutboxStore(db),
      slack,
      botToken,
      delivery: createRowDelivery({
        slack: slack as unknown as Parameters<
          typeof createRowDelivery
        >[0]["slack"],
        botToken,
        consoleOrigin: null,
      }),
      sharingOf: async () => sharing,
      outsidersIn: async () => guests,
      logger: { info: () => {}, warn: () => {} },
      consoleOrigin: null,
      batchSize: 10,
      leaseMs: 30_000,
      deadline: Date.now() + 10_000,
      queuedOnly: true,
    });
  };

  const replies = slackReplyProposalStarter({
    ...deps,
    links: createPostgresLinkedAccountStore(db),
  });
  /**
   * A reply of `slackUserId`'s in the thread, read as starting the proposal;
   * `topicId` is the topic the reply was read in, the proposal's own by default.
   */
  const reply = (
    slackUserId: string,
    body: string,
    topicId: ConversationTopicId = stage.topicId,
  ) =>
    replies.start({
      judgmentId: randomUUID() as ConversationJudgmentId,
      proposalId: stage.proposalId,
      workspaceId: stage.workspaceId,
      agentId: stage.agentId,
      teamId: TEAM,
      channelId: CHANNEL,
      topicId,
      slackUserId,
      reply: { ts: REPLY_TS, body },
    });

  /** Workspaces the agent store finds the stage's agent in. */
  const agentWorkspaces = new Set<string>([stage.workspaceId]);
  const consoleStart = consoleTaskProposalStart({
    ...deps,
    links: createPostgresLinkedAccountStore(db),
    agentStore: {
      get: async (workspaceId: string, agentId: string) =>
        agentWorkspaces.has(workspaceId) && agentId === stage.agentId
          ? ({ id: agentId } as unknown as AgentRecord)
          : null,
    },
  });
  /**
   * `userId`'s press of [Start] in the console, signed in to `workspaceId`,
   * the stage's by default; `principal` `api_key` presses with a key they made.
   */
  const web = (
    userId: string,
    proposalId: string = stage.proposalId,
    workspaceId: string = stage.workspaceId,
    principal: "user" | "api_key" = "user",
  ) =>
    withPosts(
      consoleStart.startTaskProposal(
        {
          ownerId: workspaceId,
          actor: { userId, workspaceId },
          subject: {
            actor_user_id: userId,
            principal: {
              kind: principal,
              id: principal === "user" ? userId : randomUUID(),
            },
          },
          requestId: randomUUID(),
        } as unknown as Caller,
        stage.agentId,
        proposalId as TaskProposalId,
      ),
    );

  return {
    press,
    submit,
    views,
    /** Slack says the channel's guests are `now` from now on. */
    guestsAre: (now: typeof guests) => {
      guests = now;
    },
    reply,
    web,
    results,
    created,
    ephemerals,
    ephemeralNames,
    posts,
    asked,
    unrecorded,
    thread,
    /** Slack says `of` of the person from now on. */
    personIs: (slackUserId: string, of: Record<string, unknown>) => {
      people.set(slackUserId, of);
    },
    /** Slack refuses every read of the thread from now on, with `error`. */
    refuseThreadReads: (error: Error) => {
      threadRefusal = error;
    },
    appended,
    /** Runs `run` at each read of the thread, before Slack answers it. */
    onThreadRead: (run: () => Promise<void>) => {
      beforeRead = run;
    },
    /** Runs `run` each time a session is made, before its maker is answered. */
    onCreated: (run: () => Promise<void>) => {
      afterCreate = run;
    },
    /** The warnings logged, in order. */
    warnings: () => sink.records.filter((record) => record.level === "warn"),
    refuseNextSession: (error: Error) => {
      refuseNext = error;
    },
    /** Slack refuses every ephemeral line from now on, with `error`. */
    refuseEphemerals: (error: Error) => {
      ephemeralRefusal = error;
    },
    /** The agent store finds the stage's agent in `workspaceId` too. */
    agentAlsoIn: (workspaceId: string) => {
      agentWorkspaces.add(workspaceId);
    },
    /** The agent store no longer finds the stage's agent, as for an archived one. */
    agentArchived: () => {
      agentWorkspaces.delete(stage.workspaceId);
    },
    /** The info lines logged, in order. */
    infos: () => sink.records.filter((record) => record.level === "info"),
    /** A press reads a look-around target as `reading` from now on. */
    targetReadsAs: (reading: LookAroundTargetReading) => {
      targetReading = reading;
    },
    targetReads,
    /** Slack says `says` of who shares a channel from now on. */
    sharingIs: (says: SlackChannelSharing | null) => {
      sharing = says;
    },
    sharingAsks,
    sendPosts,
    /** Once no pass is under way: the database may go. */
    postsDone: async () => {
      await passing;
    },
    /** What Slack answers the next post with; the ones after go up again. */
    answerNextPost: (answer: Promise<object>) => {
      const later = postAnswer;
      postAnswer = () => {
        postAnswer = later;
        return answer;
      };
    },
  };
}

/**
 * One run of the `slack` role's card step over the proposal's post, Slack a
 * stand-in: the edits it sent.
 */
export async function settleProposalPost(
  db: Database,
  stage: ProposalPressStage,
) {
  const store = createPostgresSlackOutboxStore(db).cards;
  if (store === undefined) throw new Error("no card store");
  return settleOneSlackCard({
    store,
    card: { channelId: CHANNEL, messageTs: stage.cardTs },
    consoleOrigin: "https://console.example",
  });
}

/**
 * The texts of an edited post's started line; it fails on a post that still
 * holds a button.
 */
export function startLine(blocks: unknown[]): string[] {
  const typed = blocks as {
    type: string;
    elements?: { type: string; text?: string }[];
  }[];
  if (typed.some((block) => block.type === "actions")) {
    throw new Error("the post still holds its [Start]");
  }
  const [line] = typed.filter(
    (block) =>
      block.type === "context" &&
      block.elements?.some((element) => element.type === "mrkdwn"),
  );
  return line?.elements?.map((element) => element.text ?? "") ?? [];
}

/** The proposal's post as the outbox keeps it. */
export async function proposalPost(db: Database, stage: ProposalPressStage) {
  const rows = await db.execute(sql`
    SELECT o.settle_state, o.settle_rendered FROM slack_outbox o
    JOIN task_proposals p ON p.turn_id = o.conversation_turn_id
    WHERE p.id = ${stage.proposalId}::uuid AND o.kind = 'task_proposal'`);
  return (
    rows as unknown as {
      rows: { settle_state: string | null; settle_rendered: string | null }[];
    }
  ).rows[0];
}

/** The proposal's row as a start leaves it. */
export async function proposalRow(db: Database, proposalId: TaskProposalId) {
  const [row] = await db
    .select({
      state: taskProposals.state,
      started_by_user_id: taskProposals.startedByUserId,
      started_session_id: taskProposals.startedSessionId,
      start_reply_ts: taskProposals.startReplyTs,
      start_post_ts: taskProposals.startPostTs,
      pressed_at: taskProposals.pressedAt,
    })
    .from(taskProposals)
    .where(eq(taskProposals.id, proposalId));
  return row;
}
