// Test fixtures only: a person's DM with an agent, written from the web and
// from Slack, over the real stores.
import { randomBytes, randomUUID } from "node:crypto";
import {
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  clientMessageIdSchema,
  conversationCallKeySchema,
  conversationTurnIdSchema,
  parseUserId,
  TASK_PROPOSAL_OPEN_FOR_MS,
  type UserId,
  type WebSessionId,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  hashConversationCallToken,
  tellsMoreThan,
  type WebInputReceipt,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { createPostgresTopicTurnContexts } from "../conversations/context-fragments.ts";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { createPostgresConversationInputStore } from "../conversations/conversation-inputs.ts";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresConversationTurnQueue } from "../conversations/conversation-turn-queue.ts";
import { createPostgresMentionTurnStatuses } from "../conversations/mention-turn-statuses.ts";
import { createPostgresTalkToldStore } from "../index.ts";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  agents,
  linkedAccounts,
  memberships,
  slackApps,
  slackInstallations,
  users,
  webSessions,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresConversationProposals } from "../surface/conversation-proposals.ts";
import { createPostgresConversationReplies } from "../surface/conversation-replies.ts";
import { createPostgresConversationRoutineProposals } from "../surface/routine-proposals.ts";
import { mirrorPosted } from "../surface/slack-input-holds.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { fixtureAgent } from "./fixture-agent.ts";
import { fixtureTeam } from "./fixture-team.ts";
import { signedIn } from "./people.ts";
import { makeFixtureRelease } from "./spec-pins.ts";
import { fixtureWebAddressKey, testBox } from "./web-address-key.ts";

const TTL_MS = 180_000;

/**
 * One agent, or the workspace's assistant, its Slack app in one team, and
 * people who each have a DM; with `workspaceId`, one more agent of a workspace
 * that is there.
 */
export async function dmTalkWorld(
  db: Database,
  {
    kind = "agent",
    workspaceId: there,
  }: { kind?: "agent" | "assistant"; workspaceId?: string } = {},
) {
  const workspaceId = there ?? randomUUID();
  const agentId = randomUUID();
  const installationId = randomUUID();
  const short = agentId.slice(0, 8).toUpperCase();
  const teamId = `T${short}`;
  const secretKey = testBox;
  if (there === undefined) {
    await db.execute(sql`
      INSERT INTO workspaces (id, slug, name)
      VALUES (${workspaceId}::uuid, ${`ws-${short}`}, 'ws')`);
  }
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    kind,
    managingTeamId:
      kind === "agent" ? await fixtureTeam(db, workspaceId) : null,
    slug: there === undefined ? "agent" : `agent-${short.toLowerCase()}`,
    name: "agent",
    status: "active",
    conversationRollout: "on",
  });
  if (kind === "assistant") await fixtureWebAddressKey(db);
  const releaseId = await makeFixtureRelease(db, { workspaceId, agentId });
  const slackAppId = randomUUID();
  await db.insert(slackApps).values({
    id: slackAppId,
    workspaceId,
    agentId,
    kind: "agent",
    state: "created",
    redirectUrl: "https://console.example/slack",
    appId: `A${short}`,
    clientId: "client",
  });
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: `A${short}`,
    teamId,
    botUserId: `B${short}`,
    status: "verified",
    verifiedAt: new Date(),
  });
  await db.insert(agentIdentities).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: `B${short}`,
    credentialRef: `slack_app:${installationId}/slack_bot_token`,
    status: "active",
  });
  const outbox = createPostgresSlackOutboxStore(db);
  const openForMs = async () => TASK_PROPOSAL_OPEN_FOR_MS;
  const replies = createPostgresConversationReplies(
    db,
    outbox,
    createPostgresConversationProposals(db, { openForMs }),
    createPostgresConversationRoutineProposals(db, { openForMs }),
  );
  const store = createPostgresConversationStore(db);
  const queue = createPostgresConversationTurnQueue(db, secretKey);
  const calls = createPostgresConversationCalls(db);
  let posts = 0;
  /** A Slack post's ts, each after the one before. */
  const nextTs = () => {
    posts += 1;
    return `1700000000.${String(posts).padStart(6, "0")}`;
  };

  return {
    workspaceId,
    agentId,
    teamId,
    slackAppId,
    installationId,
    releaseId,
    outbox,
    replies,
    secretKey,
    nextTs,

    /** Someone new, or `userId` of the workspace. */
    async person(options: { linked?: boolean; userId?: UserId } = {}) {
      const userId = options.userId ?? parseUserId(randomUUID());
      const channelId = `D${userId.slice(0, 8).toUpperCase()}`;
      if (options.userId === undefined) {
        await db.insert(users).values({
          id: userId,
          email: `${userId}@example.invalid`,
          displayName: "member",
        });
        await db
          .insert(memberships)
          .values({ workspaceId, userId, role: "member" });
      }
      const link = () =>
        db.insert(linkedAccounts).values({
          id: randomUUID(),
          workspaceId,
          userId,
          provider: "slack",
          externalTenant: teamId,
          externalUserId: `U${userId.slice(0, 8).toUpperCase()}`,
          verifiedVia: "slack_oidc",
          verifiedAt: new Date(),
        });
      if (options.linked !== false) await link();
      const conversation = await store.findOrCreateConversation({
        kind: "dm",
        workspaceId,
        agentId,
        personUserId: userId,
      });
      return dmOf({
        userId,
        caller: signedIn(workspaceId, "member", userId),
        channelId,
        conversationId: conversation.id,
        link,
      });
    },

    /** `userId` of the workspace, writing in the agent's talk with its team now. */
    async inTeamTalk(userId: UserId) {
      const [agent] = await db
        .select({ teamId: agents.managingTeamId })
        .from(agents)
        .where(eq(agents.id, agentId));
      if (agent?.teamId == null) throw new Error("the agent has no team");
      const conversation = await store.findOrCreateConversation({
        kind: "team",
        workspaceId,
        agentId,
        managingTeamId: agent.teamId,
      });
      return dmOf({ userId, channelId: "", conversationId: conversation.id });
    },
  };

  function dmOf<
    P extends {
      userId: UserId;
      channelId: string;
      conversationId: Awaited<
        ReturnType<typeof store.findOrCreateConversation>
      >["id"];
    },
  >(person: P) {
    const place = { teamId, channelId: person.channelId };
    const permitOf = (turnId: ConversationTurnId) => ({
      turnId,
      tokenHash: hashConversationCallToken(
        CONVERSATION_TURN_PERMIT_TOKEN_PREFIX + randomUUID(),
      ),
      workspaceId,
      agentId,
      conversationId: person.conversationId,
      requesterUserId: person.userId,
      releaseId,
      connectionId: "anthropic",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: TTL_MS,
    });
    async function queued(
      turnId: ConversationTurnId,
      topicId: ConversationTopicId,
      inputId: ConversationInputId,
      text: string,
    ) {
      const outcome = await queue.enqueue(
        {
          turn_id: turnId,
          scope: {
            workspace_id: workspaceId,
            agent_id: agentId,
            conversation_id: person.conversationId,
            topic_id: topicId,
          },
          model: "claude-haiku-4-5",
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.com",
            auth: { kind: "egress_token", token: randomUUID() },
          },
          call: { max_tokens: 256 },
          input: { id: randomUUID(), text },
          fresh_input: { id: randomUUID(), text },
        },
        {
          inputId,
          attempt: 1,
          priorityClass: "called",
          requester: { kind: "user", id: person.userId },
          takeBy: new Date(Date.now() + TTL_MS),
        },
      );
      if (outcome !== "queued") throw new Error(`turn ${outcome}`);
      // As one of an agent that has no memory is handed out.
      await db.execute(sql`
        UPDATE conversation_turns SET memory_folder_ids = '{}'
        WHERE id = ${turnId}::uuid`);
      return turnId;
    }
    /** Handed out to a run that starts anew, which keeps what it was told. */
    async function handedOut(turnId: ConversationTurnId) {
      const [turn] = rowsOf<{ topic_id: ConversationTopicId }>(
        await db.execute(sql`
          SELECT topic_id FROM conversation_turns WHERE id = ${turnId}::uuid`),
      );
      if (turn === undefined) throw new Error("no turn");
      const context = await createPostgresTopicTurnContexts(
        db,
        async () => "internal",
      ).assemble(
        {
          workspaceId,
          agentId,
          conversationId: person.conversationId,
          topicId: turn.topic_id,
        },
        {
          instructions: "",
          turnId,
          current: {
            inputId: null,
            body: "the message to answer",
            sources: [],
            receivedAt: new Date(),
          },
        },
      );
      if (context.outcome !== "assembled") throw new Error(context.outcome);
      const { keys, overflow } = context.sources;
      await createPostgresTalkToldStore(db).keepTold(turnId, {
        sources: { direct: [], inherited: keys, overflow },
        notes:
          context.talk?.notes !== false ||
          tellsMoreThan(keys, context.talk.said),
        work: context.talk?.work ?? [],
      });
      return { text: context.text, keys };
    }
    let webSessionId: WebSessionId | null = null;
    return {
      ...person,
      place,

      /** Signs in on the web; what is sent from now on is written in it. */
      async signIn(endsInMs = 3_600_000): Promise<WebSessionId> {
        webSessionId = webSessionIdSchema.parse(randomUUID());
        await db.insert(webSessions).values({
          id: webSessionId,
          userId: person.userId,
          tokenHash: randomBytes(32),
          expiresAt: new Date(Date.now() + endsInMs),
        });
        return webSessionId;
      },
      /** What is sent from now on names this sign-in, whoever's it is. */
      writesIn(signIn: WebSessionId) {
        webSessionId = signIn;
      },

      send(
        text: string,
        topicId: ConversationTopicId | null = null,
        clientMessageId: string = randomUUID(),
      ) {
        return createPostgresConversationInputStore(db).takeWebInput({
          workspaceId,
          agentId,
          requesterUserId: person.userId,
          webSessionId,
          conversationId: person.conversationId,
          topicId,
          clientMessageId: clientMessageIdSchema.parse(clientMessageId),
          body: text,
        });
      },

      /** A message written on the web, and the turn that answers it. */
      async writeOnWeb(
        text: string,
        topicId: ConversationTopicId | null = null,
      ): Promise<{ receipt: WebInputReceipt; turnId: ConversationTurnId }> {
        const taken = await this.send(text, topicId);
        if (taken.outcome !== "taken") throw new Error(taken.outcome);
        const { receipt } = taken;
        const turnId = conversationTurnIdSchema.parse(randomUUID());
        const issued = await calls.issueWebInputTurnAtomic({
          ...permitOf(turnId),
          topicId: receipt.topicId,
          inputId: receipt.inputId,
        });
        if (issued.outcome !== "issued") throw new Error(issued.outcome);
        await queued(turnId, receipt.topicId, receipt.inputId, text);
        return { receipt, turnId };
      },

      /** A message written in the Slack DM, in `threadTs` or in none. */
      async writeInSlack(text: string, threadTs?: string) {
        const ts = nextTs();
        const topicId =
          threadTs === undefined
            ? await store.findOrCreateFloorTopic(person.conversationId, place)
            : (
                await store.findOrCreateThreadTopic(person.conversationId, {
                  ...place,
                  threadTs,
                })
              ).id;
        const turnId = conversationTurnIdSchema.parse(randomUUID());
        const issued = await calls.issueMentionTurnAtomic({
          ...permitOf(turnId),
          topicId,
          written: [],
          installationId,
          message: { ...place, ts },
        });
        if (issued.outcome !== "issued") throw new Error(issued.outcome);
        const messageId = randomUUID() as ConversationInputId;
        await queued(turnId, topicId, messageId, text);
        // Its writer held the turn until its queue did.
        await createPostgresMentionTurnStatuses(db).releaseReset(turnId);
        return { ts, topicId, turnId, messageId };
      },

      /** The web message's own post reaches Slack, where the outbox sends it. */
      async mirrored(inputId: ConversationInputId) {
        const input = (await outbox.unmirroredInputs(100)).find(
          (each) => each.inputId === inputId,
        );
        if (input === undefined) throw new Error("the input owes no post");
        const to =
          input.place === "known"
            ? input
            : { channelId: person.channelId, threadTs: "" };
        await outbox.enqueue({
          workspaceId,
          agentId,
          appId: input.slackAppId,
          installationId,
          kind: "input_mirror",
          channelId: to.channelId,
          threadTs: to.threadTs,
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: { text: input.body },
          dedupeKey: `input_mirror:${inputId}`,
          inputId,
        });
        const ts = nextTs();
        await db.transaction(async (tx) => {
          await tx.execute(sql`
            UPDATE slack_outbox SET status = 'sent', slack_ts = ${ts}
            WHERE input_id = ${inputId}::uuid`);
          await mirrorPosted(
            tx,
            { workspaceId, inputId, installationId, ...to },
            ts,
          );
        });
        return { ts, threadTs: to.threadTs };
      },

      /** What the turn's run decided, as the runtime's tool records it. */
      async decided(
        turnId: ConversationTurnId,
        answer: string | null,
      ): Promise<void> {
        const [kept] = rowsOf(
          await db.execute(sql`
            SELECT 1 FROM conversation_turns
            WHERE id = ${turnId}::uuid AND told IS NOT NULL`),
        );
        if (kept === undefined) await handedOut(turnId);
        await db.execute(sql`
          UPDATE conversation_turns SET state = 'decided',
            decision = ${answer === null ? "no_reply" : "reply"},
            decision_reason = 'asked', answer_text = ${answer},
            ended_at = now()
          WHERE id = ${turnId}::uuid`);
        await db.execute(sql`
          UPDATE conversation_turn_queue SET state = 'ended',
            outcome = '{"outcome":"completed","text":""}'::jsonb,
            ended_at = now(), turn_nonce = NULL, turn_ciphertext = NULL
          WHERE turn_id = ${turnId}::uuid`);
      },

      /** The turn asked for work: new, or `sessionId`'s to go on with. */
      async askedForWork(turnId: ConversationTurnId, sessionId?: string) {
        const draft = { goal: "look", doneWhen: "looked", repository: null };
        await handedOut(turnId);
        await db.execute(sql`
          UPDATE conversation_turns SET state = 'decided',
            decision = ${sessionId === undefined ? "spawn_task" : "route_to_task"},
            decision_reason = 'asked', ended_at = now(),
            task_draft = ${sessionId === undefined ? JSON.stringify(draft) : null}::jsonb,
            routed_session_id = ${sessionId ?? null}::uuid
          WHERE id = ${turnId}::uuid`);
        await db.execute(sql`
          UPDATE conversation_turn_queue SET state = 'ended',
            outcome = '{"outcome":"completed","text":""}'::jsonb,
            ended_at = now(), input_kept_until = now() + interval '1 hour'
          WHERE turn_id = ${turnId}::uuid`);
      },

      async posted() {
        return rowsOf<{
          kind: string;
          thread_ts: string;
          body: { text?: string; in_talk?: true };
        }>(
          await db.execute(sql`
            SELECT kind, thread_ts, body FROM slack_outbox
            WHERE channel_id = ${person.channelId} ORDER BY seq`),
        );
      },
    };
  }
}
