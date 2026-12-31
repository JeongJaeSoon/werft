import {
  type AuditedConversationTurn,
  type ConversationAuditReadRequest,
  type ConversationAuditReadResponse,
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnBodyState,
  type ConversationTurnChannelReads,
  type ConversationTurnId,
  type ConversationTurnItem,
  INITIATOR_ROOT_KINDS,
  type ListConversationTurnsQuery,
  type ListConversationTurnsResponse,
  type NamedPerson,
  type ReadConversationTurnResponse,
  type SlackStartChannel,
  slackMessageUrl,
  type TaskProposalView,
} from "@werft-ai/contracts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type {
  ThreadPostText,
  ThreadPostTexts,
} from "../conversations/ports/thread-post-texts.ts";
import { hiddenFromAudit } from "./audit-text.ts";
import type { ConversationChannels } from "./channel-names.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
} from "./policy.ts";
import type { ConversationViewer } from "./ports/conversation-access.ts";
import { requirePermitted } from "./require-permitted.ts";
import { NOT_FOUND } from "./service-errors.ts";

/** A listed turn as stored. */
export type StoredConversationTurn = {
  item: Omit<ConversationTurnItem, "withheld">;
  conversationId: string;
  /** The channel it is in, whether or not it has a thread; null for a DM. */
  channelId: string | null;
};

/** One turn with where the message it answered is, still without any text. */
export type StoredConversationTurnAsked = StoredConversationTurn & {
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
};

export type StoredConversationTurnDetail = StoredConversationTurnAsked & {
  /** A `propose_task` turn's proposal, its result read; null for any other turn. */
  proposal: TaskProposalView | null;
};

/** An agent's conversation turns, for the people inside it. */
export interface ConversationTurnListStore {
  /**
   * Newest first by start, then id, of the conversations the viewer may see;
   * with `rootKinds`, only turns charged to one. A cursor the store did not
   * mint throws InvalidCursorError.
   */
  page(input: {
    workspaceId: string;
    agentId: string;
    viewer: ConversationViewer;
    rootKinds: readonly string[] | null;
    cursor: string | undefined;
    limit: number;
  }): Promise<{
    items: StoredConversationTurnAsked[];
    nextCursor: string | null;
    /** Those the items' requesters name, of this workspace. */
    people: NamedPerson[];
  }>;
  /**
   * A turn of the agent's list by id, whoever may see it; null for any other.
   * `toldOfUpdate`: it was told of a package update, so a guest reads neither
   * why it decided so nor what it proposed, and no routine it proposed.
   */
  turn(input: {
    workspaceId: string;
    agentId: string;
    turnId: ConversationTurnId;
  }): Promise<
    (StoredConversationTurnDetail & { toldOfUpdate: boolean }) | null
  >;
  /** Werft's own text: web messages' kept text and a turn's answer. */
  texts(input: {
    inputIds: readonly ConversationInputId[];
    turnId: ConversationTurnId | null;
  }): Promise<{
    inputs: Map<ConversationInputId, string>;
    answer: string | null;
  }>;
  /**
   * The turns of one topic of a conversation, or those in none (null), for an
   * audit read, newest first, each as `turn` reads it; null for a conversation
   * the workspace does not hold.
   */
  conversationPage(input: {
    workspaceId: string;
    conversationId: string;
    topicId: ConversationTopicId | null;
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
  /** Its reads of other channels, those the viewer may not see counted alone. */
  channelReads(
    turnId: ConversationTurnId,
    viewer: ConversationViewer,
  ): Promise<ConversationTurnChannelReads>;
}

/**
 * Who reads an agent's conversation turns: owners and the people
 * inside the agent, each of them the conversations conversation.view gives
 * them alone: a DM's its person's, a private channel's its members' now. Any
 * other turn is not there for them: no line, no count, 404 by id.
 */
export function createConversationTurnListService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: ConversationTurnListStore;
  postTexts: ThreadPostTexts;
  /** Leaves no author out, and no shared channel: for the audit read alone. */
  auditPostTexts: ThreadPostTexts;
  channels: ConversationChannels;
}) {
  const { authorization, agents, store, postTexts, auditPostTexts } = deps;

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

  const shown = (row: StoredConversationTurn): ConversationTurnItem => ({
    ...row.item,
    withheld: false,
  });

  const channelsOf = (
    caller: Caller,
    agentId: string,
    rows: readonly StoredConversationTurn[],
  ) =>
    deps.channels(
      caller,
      rows.map(({ channelId }) =>
        channelId === null ? null : { agentId, channelId },
      ),
    );

  return {
    async listConversationTurns(
      caller: Caller,
      agentId: string,
      query: ListConversationTurnsQuery,
    ): Promise<ListConversationTurnsResponse> {
      await readAgent(caller, agentId);
      const viewer = await conversationViewerFor(authorization, caller, [
        agentId,
      ]);
      const page = await store.page({
        workspaceId: caller.ownerId,
        agentId,
        viewer,
        rootKinds:
          query.initiator === undefined
            ? null
            : INITIATOR_ROOT_KINDS[query.initiator],
        cursor: query.cursor,
        limit: query.limit,
      });
      const channels = await channelsOf(caller, agentId, page.items);
      const askedOf = await askedTexts(
        caller.ownerId,
        agentId,
        page.items.filter((row, index) => tells(row, channels[index] ?? null)),
      );
      return {
        items: page.items.map((row, index) => ({
          ...inChannel(shown(row), channels[index] ?? null),
          // Why it decided so is told with the turn itself, by its id.
          decision_reason: null,
          asked: askedOf(row),
        })),
        next_cursor: page.nextCursor,
        people: viewer.guest === undefined ? page.people : [],
      };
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
      await requirePermitted(authorization, caller, "conversation.view", {
        kind: "conversation",
        id: row.conversationId,
      });
      const viewer = await conversationViewerFor(authorization, caller, [
        agentId,
      ]);
      const membersAlone = row.toldOfUpdate && viewer.guest !== undefined;
      if (membersAlone && row.item.decision === "propose_routine") {
        throw NOT_FOUND();
      }
      const [channel = null] = await channelsOf(caller, agentId, [row]);
      if (!tells(row, channel)) return withheldView(row, channel);
      const view = await opened(row, async ({ ts, sentAt }) =>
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
      return {
        ...view,
        turn: inChannel(view.turn, channel),
        channel_reads: await store.channelReads(row.item.id, viewer),
        ...(membersAlone && {
          turn: { ...inChannel(view.turn, channel), decision_reason: null },
          // A reply is in the channel as it was posted.
          ...(row.item.decision !== "reply" && {
            answer: view.answer && WITHHELD,
            proposal: null,
          }),
        }),
      };
    },

    /**
     * The primary owner's read of one thread or topic with its text, a page
     * of turns at a time, whoever's it is, hidden or not. It reads only, and
     * each page is its own recorded decision.
     */
    async auditReadConversation(
      caller: Caller,
      conversationId: string,
      request: ConversationAuditReadRequest,
    ): Promise<ConversationAuditReadResponse> {
      const { cursor, limit, topic_id: topicId, ...reason } = request;
      await requirePermitted(
        authorization,
        { ...caller, subject: { ...caller.subject, ...reason } },
        "session.audit_read",
        { kind: "conversation", id: conversationId },
      );
      const page = await store.conversationPage({
        workspaceId: caller.ownerId,
        conversationId,
        topicId,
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
        auditPostTexts,
      );
      const hiddenBody = {
        body: null,
        body_state: "hidden" as const,
        author_kind: null,
      };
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
            if (message.source !== "slack") {
              return { ...message, author_kind: null };
            }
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

  /**
   * The first part of what each listed turn was asked, as the turn's own read
   * would give it. A row not among `rows` is `withheld`. Chat threads past
   * what one request reads say `not_loaded`.
   */
  async function askedTexts(
    workspaceId: string,
    agentId: string,
    rows: readonly StoredConversationTurnAsked[],
  ) {
    const [web, slack] = await Promise.all([
      store.texts({
        inputIds: rows.flatMap(({ message }) =>
          message?.source === "web" ? [message.id] : [],
        ),
        turnId: null,
      }),
      slackTexts(
        workspaceId,
        agentId,
        // One whose record is gone stays the chat's, as its own read leaves it.
        rows.filter(({ slackOnly }) => slackOnly === null),
        postTexts,
        LISTED_THREADS,
      ),
    ]);
    const asked = new Map<ConversationTurnId, ConversationTurnItem["asked"]>();
    for (const row of rows) {
      const { message } = row;
      if (message === null) {
        asked.set(row.item.id, null);
        continue;
      }
      let said: ReturnType<typeof bodyOf>;
      if (message.source === "web") {
        const body = web.inputs.get(message.id) ?? null;
        said = { body, body_state: body === null ? "unavailable" : null };
      } else {
        said = bodyOf(
          message.post &&
            row.thread &&
            ((await slack(row)(message.post)) ?? { state: "not_loaded" }),
        );
      }
      asked.set(row.item.id, {
        ...said,
        body: said.body === null ? null : firstPart(said.body),
      });
    }
    return ({ item }: StoredConversationTurn): ConversationTurnItem["asked"] =>
      asked.has(item.id)
        ? asked.get(item.id)
        : { body: null, body_state: "withheld" };
  }

  // A page's chat texts. One chat read per thread of it, not one per turn.
  async function slackTexts(
    workspaceId: string,
    agentId: string,
    rows: readonly StoredConversationTurnAsked[],
    from: ThreadPostTexts,
    within: { threads: number; ms: number } | null = null,
  ) {
    type Thread = NonNullable<StoredConversationTurnAsked["thread"]>;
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
    const threads = [...wanted].slice(0, within?.threads);
    const began = performance.now();
    for (let next = 0; next < threads.length; next += THREADS_AT_ONCE) {
      if (within !== null && performance.now() - began >= within.ms) break;
      await Promise.all(
        threads
          .slice(next, next + THREADS_AT_ONCE)
          .map(async ([key, { thread, dm, posts }]) => {
            read.set(
              key,
              await from.texts({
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
    return (row: StoredConversationTurnAsked) =>
      async ({ ts }: { ts: string; sentAt?: string }) =>
        row.thread === null ? undefined : read.get(keyOf(row.thread))?.get(ts);
  }

  /** A turn the reader is not told the words of: what its line in the list has. */
  function withheldView(
    row: StoredConversationTurnDetail,
    channel: SlackStartChannel | null,
  ): ReadConversationTurnResponse {
    const said = WITHHELD;
    // Each link names its channel.
    const linkTold = (post: Parameters<typeof linkOf>[0]) =>
      unseen(channel) ? null : linkOf(post);
    const { message, slackOnly } = row;
    return {
      turn: {
        ...inChannel(shown(row), channel),
        decision_reason: null,
        withheld: true,
      },
      slack_only: slackOnly && { slack: linkTold(slackOnly.post) },
      messages: message
        ? [
            {
              id: message.id,
              source: message.source,
              sent_at: message.sentAt,
              ...said,
              slack: linkTold(message.post),
            },
          ]
        : [],
      answer: hasAnswer(row) ? said : null,
      proposal: null,
      repository_reads: null,
    };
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
      turn: shown(row),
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

const WITHHELD = { body: null, body_state: "withheld" as const };

const THREADS_AT_ONCE = 8;

/**
 * What a page of the list asks of the chat, which holds the app to some fifty
 * thread reads a minute: its newest threads, and no more of them once this
 * long has gone by.
 */
const LISTED_THREADS = { threads: 24, ms: 1_500 };

const FIRST_PART_CHARACTERS = 120;

/** One line of a text, cut where a table's cell would cut it anyway. */
function firstPart(text: string): string {
  const characters = [...text.replace(/\s+/g, " ").trim()];
  return characters.length <= FIRST_PART_CHARACTERS
    ? characters.join("")
    : `${characters.slice(0, FIRST_PART_CHARACTERS).join("").trimEnd()}…`;
}

/**
 * Whether the reader is told what was said in a turn they may view: in a DM,
 * and in a channel confirmed to be one they may see now.
 */
const tells = (
  { item }: StoredConversationTurn,
  channel: SlackStartChannel | null,
) => item.place === "dm" || (channel !== null && channel.name !== null);

/** A private channel the reader is not in: neither its name nor its id goes. */
const unseen = (channel: SlackStartChannel | null) =>
  channel !== null && channel.name === null;

const inChannel = (
  turn: ConversationTurnItem,
  channel: SlackStartChannel | null,
): ConversationTurnItem => ({
  ...turn,
  slack_thread: unseen(channel) ? null : turn.slack_thread,
  slack_channel: channel,
});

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

// An audit read also says who wrote a text, or why it will not come.
const saying = <T>(shown: T, read: ThreadPostText | null | undefined) => ({
  ...shown,
  author_kind: read?.state === "read" ? (read.authorKind ?? null) : null,
  ...(read && read.state !== "read" && read.why && { body_state: read.why }),
});

export type ConversationTurnListService = ReturnType<
  typeof createConversationTurnListService
>;
