import {
  apiName,
  type ConversationId,
  type ConversationTurnId,
  type ListTeamThreadsQuery,
  type ListTeamThreadsResponse,
  type PostTeamTalkMessageRequest,
  type PostTeamTalkMessageResponse,
  parseUserId,
  type ReadTeamTalkQuery,
  type ReadTeamTalkResponse,
  type StartDmTaskDraftRequest,
  type StartDmTaskDraftResponse,
  type TeamTalkItem,
  type TeamThread,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  type ChannelNameGate,
  type ConversationChannels,
  NOT_FOUND,
  requireAllowed,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  agentBudgetZeroError,
  answerableIn,
  type MessageFileStore,
  type SessionFleetReader,
  seesBudgetAmounts,
  viewerFor,
} from "../sessions/index.ts";
import {
  createDirectMessageReads,
  withReadChannelNames,
} from "./direct-message-reads.ts";
import type { ConversationInputStore } from "./ports/conversation-input-store.ts";
import type { ConversationStore } from "./ports/conversation-store.ts";
import type {
  TeamTalkMessage,
  TeamTalkReadStore,
} from "./ports/team-talk-read-store.ts";
import { createWebInputService, type WebInputTurns } from "./web-inputs.ts";
import {
  draftAnswer,
  webMessageAnswer,
  webMessageText,
} from "./web-message-posts.ts";
import type { WebTaskDraftStart } from "./web-task-drafts.ts";

type TalkAction = "conversation.view" | "conversation.post";

/**
 * The one talk an agent has with the team that manages it. Whoever is inside
 * the agent reads and writes in it, a signed-in person alone; to anyone else
 * there is none, as for an agent no team manages. No key reaches it.
 */
export function createTeamTalkService(
  deps: Parameters<typeof createDirectMessageReads>[0] & {
    authorization: AuthorizationPolicy;
    channelNames: ChannelNameGate;
    channels: ConversationChannels;
    fleet: SessionFleetReader;
    teamTalks: TeamTalkReadStore;
    conversations: Pick<ConversationStore, "findOrCreateConversation">;
    inputs: ConversationInputStore;
    files: Pick<MessageFileStore, "namesOf">;
    turns: WebInputTurns;
    drafts: { start: WebTaskDraftStart };
  },
) {
  const { authorization, agents, teamTalks } = deps;
  const { described } = createDirectMessageReads(deps);
  const web = createWebInputService({
    conversations: deps.conversations,
    inputs: deps.inputs,
    turns: deps.turns,
    agents,
  });

  async function person(caller: Caller, action: TalkAction) {
    const principal = caller.subject.principal;
    if (principal?.kind !== "user") {
      // The policy refuses every key a conversation, and records it.
      await requirePermitted(authorization, caller, action, {
        kind: "conversation",
        id: null,
      });
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person is in a team's talk",
      );
    }
    return principal;
  }

  const allowed = async (
    caller: Caller,
    action: TalkAction,
    conversationId: ConversationId,
  ) => ({
    action,
    conversationId,
    decision: await requireAllowed(authorization, caller, action, {
      kind: "conversation",
      id: conversationId,
    }),
  });

  /** The talk as `caller` reaches it now; one not begun has no conversation. */
  async function reached(caller: Caller, agentId: string, action: TalkAction) {
    const principal = await person(caller, action);
    const [talk, { viewer }] = await Promise.all([
      teamTalks.teamTalk({
        workspaceId: caller.ownerId,
        agentId,
        userId: principal.id,
      }),
      viewerFor(authorization, caller),
    ]);
    if (talk === null || !talk.inside || viewer.guest !== undefined) {
      throw NOT_FOUND();
    }
    if (talk.conversationId !== null) {
      await allowed(caller, action, talk.conversationId);
    }
    return { ...talk, principal, viewer };
  }

  return {
    async read(
      caller: Caller,
      agentId: string,
      query: ReadTeamTalkQuery,
    ): Promise<ReadTeamTalkResponse> {
      const { team, conversationId, topicId, viewer } = await reached(
        caller,
        agentId,
        "conversation.view",
      );
      const { items, open, nextCursor } =
        conversationId === null
          ? { items: [], open: false, nextCursor: null }
          : await teamTalks.talk({
              workspaceId: caller.ownerId,
              conversationId,
              viewer,
              cursor: query.cursor,
              limit: query.limit,
            });
      const { messages, rollout_on } = await withReadChannelNames(
        deps.channelNames,
        caller,
        agentId,
        await described<TeamTalkMessage>(
          caller.ownerId,
          agentId,
          items.flatMap((item) => (item.kind === "message" ? [item] : [])),
          (agent) => seesBudgetAmounts(authorization, caller, agent),
          true,
        ),
      );
      const said = [...messages];
      return {
        team,
        topic_id: topicId,
        open,
        rollout_on,
        next_cursor: nextCursor,
        items: items.flatMap((item): TeamTalkItem[] => {
          if (item.kind === "request") return [item];
          if (item.kind === "routine_run") {
            return [{ ...item, reason: item.reason && apiName(item.reason) }];
          }
          if (item.kind === "answer") {
            const { slack_late: _, ...answer } = item;
            return [answer];
          }
          const message = said.shift();
          if (message === undefined) return [];
          const {
            source: _source,
            slack: _slack,
            mirror: _mirror,
            topic_id: _topic,
            ...shown
          } = message;
          return [shown];
        }),
      };
    },

    /** The work asked for in the talk, and in the channels the caller sees. */
    async threads(
      caller: Caller,
      agentId: string,
      query: ListTeamThreadsQuery,
    ): Promise<ListTeamThreadsResponse> {
      const { conversationId, viewer } = await reached(
        caller,
        agentId,
        "conversation.view",
      );
      const { answerable } = await answerableIn(
        authorization,
        deps.fleet,
        caller,
        {},
        viewer,
        [agentId],
      );
      const { items, counts, nextCursor } = await teamTalks.threads({
        workspaceId: caller.ownerId,
        agentId,
        conversationId,
        viewer,
        waitingOn: [...new Set(answerable.map(({ sessionId }) => sessionId))],
        group: query.group,
        cursor: query.cursor,
        limit: query.limit,
      });
      const channelIds = [
        ...new Set(
          items.flatMap(({ place }) =>
            place.kind === "channel" ? [place.id] : [],
          ),
        ),
      ];
      const told = await deps.channels(
        caller,
        channelIds.map((channelId) => ({ agentId, channelId })),
      );
      const names = new Map(
        channelIds.map((id, index) => [id, told[index]?.name ?? null]),
      );
      return {
        counts,
        next_cursor: nextCursor,
        items: items.map(
          ({ place, ...thread }): TeamThread => ({
            ...thread,
            place:
              place.kind === "channel"
                ? { ...place, name: names.get(place.id) ?? null }
                : place,
          }),
        ),
      };
    },

    /** `body` is read once the caller is a person who is in the talk. */
    async post(
      caller: Caller,
      agentId: string,
      body: () => Promise<PostTeamTalkMessageRequest>,
      timeZone?: string,
    ): Promise<PostTeamTalkMessageResponse> {
      const { team, principal } = await reached(
        caller,
        agentId,
        "conversation.post",
      );
      const request = await body();
      const workspaceId = caller.ownerId;
      const text = await webMessageText(
        deps.files,
        { workspaceId, userId: principal.id },
        request,
      );
      const record = await agents.get(workspaceId, agentId);
      if (record === null) throw NOT_FOUND();
      // A budget lowered to 0 after this read is refused at the turn's call.
      if (record.agent.awaiting_budget) throw agentBudgetZeroError();
      const place = { kind: "team", managingTeamId: team.id } as const;
      const conversation = await deps.conversations.findOrCreateConversation({
        ...place,
        workspaceId,
        agentId,
      });
      const { decision } = await allowed(
        caller,
        "conversation.post",
        conversation.id,
      );
      const { id, not_started } = await webMessageAnswer(
        deps.inputs,
        workspaceId,
        record,
        await web.receive({
          grant: {
            action: "conversation.post",
            conversationId: conversation.id,
            decision,
          },
          workspaceId,
          agentId,
          requesterUserId: parseUserId(principal.id),
          webSessionId: caller.actor?.webSessionId ?? null,
          place,
          topicId: null,
          clientMessageId: request.client_message_id,
          body: text,
          fileIds: request.file_ids ?? [],
          ...(timeZone && { timeZone }),
        }),
      );
      return { id, not_started };
    },

    /**
     * [시작] on the draft of a task the caller asked for in the talk: another
     * person's is not found.
     */
    async startTaskDraft(
      caller: Caller,
      agentId: string,
      turnId: ConversationTurnId,
      body: () => Promise<StartDmTaskDraftRequest>,
    ): Promise<StartDmTaskDraftResponse> {
      const { conversationId, principal } = await reached(
        caller,
        agentId,
        "conversation.post",
      );
      const { draft, text } = await body();
      if (conversationId === null) throw NOT_FOUND();
      return draftAnswer(
        await deps.drafts.start({
          workspaceId: caller.ownerId,
          agentId,
          conversationId,
          requesterUserId: principal.id,
          turnId,
          draft,
          text,
        }),
      );
    },
  };
}

export type TeamTalkService = ReturnType<typeof createTeamTalkService>;
