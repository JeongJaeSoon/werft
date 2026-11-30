// Test fixtures only: an agent bound to a Slack channel and a member who
// speaks to it through their Slack link, with inputs for the session write
// shaped as the Slack handler's requests reach it. They are built here, not by
// the handler: no thread link is reserved, and `payloadHash` is a stand-in
// for the hash the session service makes of the request's body.
import { randomUUID } from "node:crypto";
import {
  type ConversationId,
  type ConversationTopicId,
  conversationIdSchema,
  conversationTopicIdSchema,
  type SlackMessageRef,
  TASK_CLOSING_DEFAULT,
  TASK_LIMITS_DEFAULT,
  TASK_OPEN_LIMIT_PER_AGENT,
  TASK_OPEN_LIMIT_PER_CONVERSATION,
} from "@werft-ai/contracts";
import {
  type AcceptSessionInput,
  type AppendMessageInput,
  type Caller,
  type MessageIntake,
  messageOrigin,
  type SessionInputOrigin,
  type StoredSourceSet,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  conversationTopics,
  linkedAccounts,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";
import { joinFixtureTeam } from "./fixture-team.ts";
import { idOf, person } from "./people.ts";
import { makeFixtureRelease, TEST_MODEL } from "./spec-pins.ts";

export const SLACK_TEAM = "T0A1";
export const SLACK_CHANNEL = "C0A1";
/** The thread's root, and two replies in it. */
export const FIRST_TS = "1792800000.000100";
export const SECOND_TS = "1792800000.000200";
export const THIRD_TS = "1792800000.000300";

const ROOMY = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };

/**
 * A workspace of its own whose agent is bound to one public Slack channel, a
 * member inside the agent who speaks through their Slack link, the channel's
 * conversation and one topic of it.
 */
export async function slackAcceptanceStage(db: Database) {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!release) throw new Error("no release");
  const agentId = release.agentId;
  const member = await person(db, workspaceId, "member");
  const userId = idOf(member);
  await joinFixtureTeam(db, workspaceId, userId);
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: `A${installationId.slice(0, 8)}`,
    teamId: SLACK_TEAM,
  });
  const bindingId = randomUUID();
  await db.insert(surfaceBindings).values({
    id: bindingId,
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: SLACK_CHANNEL,
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  const conversationId: ConversationId = conversationIdSchema.parse(
    (
      await createPostgresConversationStore(db).findOrCreateConversation({
        kind: "channel",
        workspaceId,
        agentId,
        teamId: SLACK_TEAM,
        channelId: SLACK_CHANNEL,
      })
    ).id,
  );
  const topicId: ConversationTopicId = conversationTopicIdSchema.parse(
    randomUUID(),
  );
  await db.insert(conversationTopics).values({
    id: topicId,
    workspaceId,
    agentId,
    conversationId,
    conversationKind: "channel",
    slackTeamId: SLACK_TEAM,
    slackChannelId: SLACK_CHANNEL,
    slackThreadTs: FIRST_TS,
  });
  const linkedAccountId = randomUUID();
  await db.insert(linkedAccounts).values({
    id: linkedAccountId,
    workspaceId,
    userId,
    provider: "slack",
    externalTenant: SLACK_TEAM,
    externalUserId: `U${linkedAccountId.slice(0, 8)}`,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  const actor = member.actor;
  if (!actor) throw new Error("no actor");
  // As the Slack channel hands a person's message to the write.
  const caller: Caller = {
    ...member,
    subject: {
      ...member.subject,
      surface: { kind: "slack", channel_id: SLACK_CHANNEL },
    },
    actor: {
      ...actor,
      principal: { kind: "installation", id: installationId },
      linkedAccount: { id: linkedAccountId, revision: 1 },
    },
  };
  return {
    workspaceId,
    releaseId,
    agentId,
    userId,
    installationId,
    bindingId,
    conversationId,
    topicId,
    linkedAccountId,
    caller,
  };
}

export type SlackAcceptanceStage = Awaited<
  ReturnType<typeof slackAcceptanceStage>
>;

export const slackMessageAt = (ts: string): SlackMessageRef => ({
  team_id: SLACK_TEAM,
  channel_id: SLACK_CHANNEL,
  ts,
  thread_ts: ts === FIRST_TS ? null : FIRST_TS,
  permalink: null,
});

/** Where a message is, as a stored source set names it. */
export const slackPlaceAt = (ts: string) => ({
  team_id: SLACK_TEAM,
  channel_id: SLACK_CHANNEL,
  ts,
});

/** The origin of an input from the message at `ts`, as the Slack handler gives it. */
export const slackOriginAt = (
  ts: string,
  intake: MessageIntake = {},
  message: Partial<SlackMessageRef> = {},
): SessionInputOrigin =>
  messageOrigin({ ...slackMessageAt(ts), ...message }, intake);

/** What the conversation turn that opens a task from FIRST_TS read. */
export const slackTaskSources: StoredSourceSet = {
  direct: [slackPlaceAt(FIRST_TS)],
  inherited: [],
};

/** The origin of a task's first input: the mention, with what its turn read. */
export const slackTaskOrigin = (
  stage: SlackAcceptanceStage,
  sources: StoredSourceSet | null = slackTaskSources,
): SessionInputOrigin =>
  slackOriginAt(FIRST_TS, {
    topic: { topicId: stage.topicId, engagement: "mention" },
    sources,
  });

type Task = NonNullable<AcceptSessionInput["task"]>;

/**
 * The task a conversation turn opens from the mention at FIRST_TS; its input
 * comes with slackTaskOrigin.
 */
export const slackTask = (overrides: Partial<Task> = {}): Task => ({
  requestText: "write the notes",
  interpretation: {
    goal: "the notes are written",
    doneWhen: "a pull request is open",
    limits: { ...TASK_LIMITS_DEFAULT },
  },
  closing: TASK_CLOSING_DEFAULT,
  openLimits: {
    conversation: TASK_OPEN_LIMIT_PER_CONVERSATION,
    agent: TASK_OPEN_LIMIT_PER_AGENT,
  },
  ...overrides,
});

/** A session the mention at FIRST_TS opens. */
export const slackStart = (
  stage: SlackAcceptanceStage,
  overrides: Partial<AcceptSessionInput> = {},
): AcceptSessionInput => ({
  principal: stage.caller,
  idempotencyKey: randomUUID(),
  payloadHash: "create",
  callerSubject: stage.caller.subject,
  channel: "slack",
  title: "write the notes",
  titleSource: "derived",
  repository: "none",
  agentReleaseId: stage.releaseId,
  model: TEST_MODEL,
  parentConversationId: stage.conversationId,
  // A task's mention carries what the turn that opened it read.
  origin:
    overrides.task === undefined
      ? slackOriginAt(FIRST_TS, {
          topic: { topicId: stage.topicId, engagement: "mention" },
        })
      : slackTaskOrigin(stage),
  message: "write the notes",
  limits: ROOMY,
  ...overrides,
});

/** The reply at SECOND_TS in the session's thread. */
export const slackReply = (
  stage: SlackAcceptanceStage,
  sessionId: string,
  overrides: Partial<AppendMessageInput> = {},
): AppendMessageInput => ({
  principal: stage.caller,
  sessionId,
  idempotencyKey: `${SLACK_TEAM}:${SLACK_CHANNEL}:${SECOND_TS}`,
  payloadHash: "append",
  callerSubject: stage.caller.subject,
  channel: "slack",
  origin: slackOriginAt(SECOND_TS, {
    topic: { topicId: stage.topicId, engagement: "bound" },
  }),
  message: "and the summary",
  limits: ROOMY,
  ...overrides,
});
