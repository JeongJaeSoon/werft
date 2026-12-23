import {
  type AuditedConversationTurn,
  type AuditReadRequest,
  type ConversationAuditReadResponse,
  type ConversationInputId,
  type ConversationTurnBodyState,
  type ConversationTurnId,
  type ConversationTurnItem,
  INITIATOR_ROOT_KINDS,
  type ListConversationTurnsQuery,
  type ListConversationTurnsResponse,
  type ReadConversationTurnResponse,
  slackMessageUrl,
  type TaskProposalView,
} from "@werft-ai/contracts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type {
  ThreadPostText,
  ThreadPostTexts,
} from "../conversations/ports/thread-post-texts.ts";
import { hiddenFromAudit } from "./audit-text.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import {
  permitted,
  requirePermitted,
  wouldAllow,
} from "./require-permitted.ts";
import { NOT_FOUND } from "./service-errors.ts";

/** A listed turn as stored: its reason as written, whoever reads it. */
export type StoredConversationTurn = {
  item: Omit<ConversationTurnItem, "withheld">;
  conversationId: string;
  /** A DM, or a channel no binding calls public: its text is not every admin's. */
  closed: boolean;
};

/** One turn with what it answered, still without any text. */
export type StoredConversationTurnDetail = StoredConversationTurn & {
  /** The topic's chat thread; null for a web topic the chat has not placed. */
  thread: { teamId: string; channelId: string; ts: string } | null;
  message: {
    id: ConversationInputId;
    source: "web" | "slack";
    sentAt: string;
    /** Where the chat holds the message; null for one only Werft has. */
    post: { channelId: string; ts: string } | null;
  } | null;
  /**
   * A Slack turn whose message's input row is gone: where its sources say
   * the message is, or null when they name no place. Null for any other turn.
   */
  slackOnly: { post: { channelId: string; ts: string } | null } | null;
  /** A `propose_task` turn's proposal, its result read; null for any other turn. */
  proposal: TaskProposalView | null;
};

/** An agent's conversation turns, for its admins. */
export interface ConversationTurnListStore {
  /**
   * Newest first by start, then id; with `rootKinds`, only turns charged to
   * one. A cursor the store did not mint throws InvalidCursorError.
   */
  page(input: {
    workspaceId: string;
    agentId: string;
    rootKinds: readonly string[] | null;
    cursor: string | undefined;
    limit: number;
  }): Promise<{ items: StoredConversationTurn[]; nextCursor: string | null }>;
  /** A turn the page would list, by id; null for any other. */
  turn(input: {
    workspaceId: string;
    agentId: string;
    turnId: ConversationTurnId;
  }): Promise<StoredConversationTurnDetail | null>;
  /** Werft's own text: web messages' kept text and a turn's answer. */
  texts(input: {
    inputIds: readonly ConversationInputId[];
    turnId: ConversationTurnId | null;
  }): Promise<{
    inputs: Map<ConversationInputId, string>;
    answer: string | null;
  }>;
  /**
   * One conversation's turns for an audit read, newest first, each as `turn`
   * reads it; null for a conversation the workspace does not hold.
   */
  conversationPage(input: {
    workspaceId: string;
    conversationId: string;
    cursor: string | undefined;
    limit: number;
  }): Promise<{
    conversation: ConversationAuditReadResponse["conversation"];
    items: (StoredConversationTurnDetail & { sessionIds: string[] })[];
    nextCursor: string | null;
    /** The workspace's `audit_slack_text_hidden`, as this read finds it. */
    slackTextHidden: boolean;
  } | null>;
  /** The places in repositories the turn read, first read first. */
  repositoryReads(
    turnId: ConversationTurnId,
  ): Promise<NonNullable<ReadConversationTurnResponse["repository_reads"]>>;
}

/**
 * Who reads an agent's conversation turns: owners, admins and the agent's
 * admins, every place's alike, a DM's and a private channel's too (the owner's
 * call), as metadata, the tools a turn used included. What was said (people's
 * messages, the answer, the agent's reason) and the places it read in
 * repositories are the conversation's: a DM's its
 * person's alone, a private channel's its members' now, as conversation.view
 * judges; a refusal there withholds the text and reads none of it.
 */
export function createConversationTurnListService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: ConversationTurnListStore;
  postTexts: ThreadPostTexts;
}) {
  const { authorization, agents, store, postTexts } = deps;

  async function readAgent(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, "conversation_turn.read", {
      kind: "agent",
      id: agentId,
    });
    // A manager is allowed whatever the id names; a deleted agent's turns
    // are not listed either.
    if ((await agents.get(caller.ownerId, agentId)) === null) {
      throw NOT_FOUND();
    }
  }

  const shown = (
    row: StoredConversationTurn,
    withheld: boolean,
  ): ConversationTurnItem => ({
    ...row.item,
    decision_reason: withheld ? null : row.item.decision_reason,
    withheld,
  });

  return {
    async listConversationTurns(
      caller: Caller,
      agentId: string,
      query: ListConversationTurnsQuery,
    ): Promise<ListConversationTurnsResponse> {
      await readAgent(caller, agentId);
      const page = await store.page({
        workspaceId: caller.ownerId,
        agentId,
        rootKinds:
          query.initiator === undefined
            ? null
            : INITIATOR_ROOT_KINDS[query.initiator],
        cursor: query.cursor,
        limit: query.limit,
      });
      // Once per closed conversation on the page; a list offers a line, so
      // the decision is not kept, as the turn's own read keeps it.
      const viewable = new Map<string, boolean>();
      const items: ConversationTurnItem[] = [];
      for (const row of page.items) {
        let open = !row.closed;
        if (row.closed) {
          const known = viewable.get(row.conversationId);
          open =
            known ??
            (await wouldAllow(authorization, caller, "conversation.view", {
              kind: "conversation",
              id: row.conversationId,
            }));
          viewable.set(row.conversationId, open);
        }
        items.push(shown(row, !open));
      }
      return { items, next_cursor: page.nextCursor };
    },

    async readConversationTurn(
      caller: Caller,
      agentId: string,
      turnId: ConversationTurnId,
    ): Promise<ReadConversationTurnResponse> {
      await readAgent(caller, agentId);
      const row = await store.turn({
        workspaceId: caller.ownerId,
        agentId,
        turnId,
      });
      if (row === null) throw NOT_FOUND();
      const withheld =
        row.closed &&
        !(await permitted(authorization, caller, "conversation.view", {
          kind: "conversation",
          id: row.conversationId,
        }));
      if (withheld) {
        const { message } = row;
        return {
          turn: shown(row, true),
          slack_only: slackOnlyOf(row),
          messages: message
            ? [
                {
                  id: message.id,
                  source: message.source,
                  sent_at: message.sentAt,
                  body: null,
                  body_state: "withheld",
                  slack: linkOf(message.post),
                },
              ]
            : [],
          answer: hasAnswer(row)
            ? { body: null, body_state: "withheld" }
            : null,
          proposal: row.proposal,
          repository_reads: null,
        };
      }
      return opened(row, async ({ ts, sentAt }) =>
        row.thread === null
          ? undefined
          : (
              await postTexts.texts({
                workspaceId: caller.ownerId,
                agentId,
                thread: row.thread,
                // The turn's conversation row, whose topic the thread is.
                dm: row.item.place === "dm",
                posts: [{ ts, sentAt }],
              })
            ).get(ts),
      );
    },

    /**
     * The primary owner's read of one conversation with its text, a page of
     * turns at a time, whoever's it is. It reads only, and each page is its
     * own recorded decision.
     */
    async auditReadConversation(
      caller: Caller,
      conversationId: string,
      request: AuditReadRequest,
    ): Promise<ConversationAuditReadResponse> {
      const { cursor, limit, ...reason } = request;
      await requirePermitted(
        authorization,
        { ...caller, subject: { ...caller.subject, ...reason } },
        "session.audit_read",
        { kind: "conversation", id: conversationId },
      );
      const page = await store.conversationPage({
        workspaceId: caller.ownerId,
        conversationId,
        cursor,
        limit,
      });
      if (page === null) throw NOT_FOUND();
      const agentId = page.conversation.agent_id;
      // A hidden text is not read from Slack at all.
      const hidden = hiddenFromAudit(page.slackTextHidden, "slack_message");
      const textsOf = await slackTexts(
        caller.ownerId,
        agentId,
        hidden ? [] : page.items,
      );
      const hiddenBody = { body: null, body_state: "hidden" as const };
      const items: AuditedConversationTurn[] = [];
      for (const row of page.items) {
        const read = textsOf(row);
        const view = await opened(row, read);
        const post = row.slackOnly?.post;
        const only =
          post && (await read({ ts: post.ts, sentAt: row.item.started_at }));
        const asked = row.message?.post;
        const said =
          asked &&
          (await read({ ts: asked.ts, sentAt: row.message?.sentAt ?? "" }));
        items.push({
          ...view,
          messages: view.messages.map((message) => {
            if (message.source !== "slack") return message;
            if (hidden) return { ...message, ...hiddenBody };
            return saying(message, said);
          }),
          slack_only: view.slack_only
            ? {
                ...view.slack_only,
                ...(hidden ? hiddenBody : saying(bodyOf(only), only)),
              }
            : null,
          session_ids: row.sessionIds,
        });
      }
      return {
        conversation: page.conversation,
        items,
        next_cursor: page.nextCursor,
      };
    },
  };

  // One chat read per thread of the page, not one per turn.
  async function slackTexts(
    workspaceId: string,
    agentId: string,
    rows: readonly StoredConversationTurnDetail[],
  ) {
    type Thread = NonNullable<StoredConversationTurnDetail["thread"]>;
    const keyOf = (thread: Thread) =>
      `${thread.teamId}:${thread.channelId}:${thread.ts}`;
    const wanted = new Map<
      string,
      { thread: Thread; dm: boolean; posts: Map<string, string> }
    >();
    for (const { thread, message, slackOnly, item } of rows) {
      if (thread === null) continue;
      const asked =
        message?.source === "slack" && message.post
          ? { ts: message.post.ts, sentAt: message.sentAt }
          : slackOnly?.post
            ? { ts: slackOnly.post.ts, sentAt: item.started_at }
            : null;
      if (asked === null) continue;
      const known = wanted.get(keyOf(thread)) ?? {
        thread,
        dm: item.place === "dm",
        posts: new Map<string, string>(),
      };
      known.posts.set(asked.ts, asked.sentAt);
      wanted.set(keyOf(thread), known);
    }
    const read = new Map<string, Map<string, ThreadPostText>>();
    // One after another, a page of slow threads outlasts the request.
    const threads = [...wanted];
    for (let from = 0; from < threads.length; from += THREADS_AT_ONCE) {
      await Promise.all(
        threads
          .slice(from, from + THREADS_AT_ONCE)
          .map(async ([key, { thread, dm, posts }]) => {
            read.set(
              key,
              await postTexts.texts({
                workspaceId,
                agentId,
                thread,
                dm,
                posts: [...posts].map(([ts, sentAt]) => ({ ts, sentAt })),
              }),
            );
          }),
      );
    }
    return (row: StoredConversationTurnDetail) =>
      async ({ ts }: { ts: string; sentAt: string }) =>
        row.thread === null ? undefined : read.get(keyOf(row.thread))?.get(ts);
  }

  // The turn with what was said. `slack` reads a post of its thread now.
  async function opened(
    row: StoredConversationTurnDetail,
    slack: (post: {
      ts: string;
      sentAt: string;
    }) => Promise<ThreadPostText | undefined>,
  ): Promise<ReadConversationTurnResponse> {
    const { message } = row;
    const replied = hasAnswer(row);
    const texts = await store.texts({
      inputIds: message?.source === "web" ? [message.id] : [],
      turnId: replied ? row.item.id : null,
    });
    let said = {
      body: null as string | null,
      body_state: null as ConversationTurnBodyState | null,
    };
    if (message?.source === "web") {
      const body = texts.inputs.get(message.id) ?? null;
      said = { body, body_state: body === null ? "unavailable" : null };
    } else if (message !== null) {
      // A chat message is read from the chat each time and never kept.
      said = bodyOf(
        message.post &&
          (await slack({ ts: message.post.ts, sentAt: message.sentAt })),
      );
    }
    return {
      turn: shown(row, false),
      slack_only: slackOnlyOf(row),
      messages: message
        ? [
            {
              id: message.id,
              source: message.source,
              sent_at: message.sentAt,
              ...said,
              slack: linkOf(message.post),
            },
          ]
        : [],
      answer: replied
        ? {
            body: texts.answer,
            body_state: texts.answer === null ? "unavailable" : null,
          }
        : null,
      proposal: row.proposal,
      repository_reads: await store.repositoryReads(row.item.id),
    };
  }
}

const THREADS_AT_ONCE = 8;

// A proposal's words are kept as a reply's answer is.
const hasAnswer = ({ item }: StoredConversationTurnDetail) =>
  item.decision === "reply" ||
  item.decision === "propose_task" ||
  item.decision === "propose_routine";

const linkOf = (post: { channelId: string; ts: string } | null | undefined) =>
  post ? { ts: post.ts, url: slackMessageUrl(post.channelId, post.ts) } : null;

// A place and its link alone: the text stays Slack's.
const slackOnlyOf = ({ slackOnly }: StoredConversationTurnDetail) =>
  slackOnly && { slack: linkOf(slackOnly.post) };

const bodyOf = (
  read: ThreadPostText | null | undefined,
): { body: string | null; body_state: ConversationTurnBodyState | null } =>
  read?.state === "read"
    ? { body: read.text, body_state: null }
    : { body: null, body_state: read?.state ?? "unavailable" };

// An audit read also says why a text will not come.
const saying = <T>(shown: T, read: ThreadPostText | null | undefined) =>
  read && read.state !== "read" && read.why
    ? { ...shown, body_state: read.why }
    : shown;

export type ConversationTurnListService = ReturnType<
  typeof createConversationTurnListService
>;
