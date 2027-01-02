import type {
  AnswerChannelsRead,
  ConversationId,
  ConversationTopicId,
  SurfaceChannelKind,
} from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import {
  type SessionService,
  ThreadContinued,
  type ThreadGoneOn,
} from "../sessions/index.ts";
import type {
  InputFiles,
  ToldChannels,
  WokenBy,
} from "../sessions/ports/session-unit-of-work.ts";
import type {
  SessionLinkRecord,
  SessionLinkReservation,
  SessionLinkStore,
} from "../surface/ports/session-link-store.ts";
import type {
  Conversation,
  ConversationStore,
} from "./ports/conversation-store.ts";
import type { ReadBefore } from "./text-authors.ts";

/** Where a thread is: a person's DM, or a channel. */
export type ThreadPlace = {
  dm: boolean;
  /** The DM's person; null in a channel, or a DM whose person is unknown. */
  personUserId: string | null;
  channelId: string;
};

type ThreadAgent = { workspaceId: string; agentId: string };

type SessionOrigin = NonNullable<
  Parameters<SessionService["createSession"]>[1]["origin"]
>;

type SessionTask = NonNullable<
  Parameters<SessionService["createSession"]>[1]["task"]
>;

/** The thread's open link and the session it holds, or its revoked link. */
export type ThreadRoute =
  | "revoked"
  | { link: SessionLinkRecord | null; sessionId: string | null };

/** What a message that opens the link's session starts it with. */
export type ThreadOpening = {
  message: string;
  /** The session's name; absent for one derived from the message. */
  title?: string;
  /** What the derived name is cut from, when the message says more than it. */
  titleFrom?: string;
  /** The repository the session works in; absent for the release's own. */
  repositoryId?: string;
  shareScope: "private" | "private_channel" | undefined;
  /** As `AcceptSessionInput.staysPrivate`. */
  staysPrivate?: true;
  /** As `AcceptSessionInput.closedToGuests`. */
  closedToGuests?: ToldChannels;
  /** As `AcceptSessionInput.foundBySearch`. */
  foundBySearch?: AnswerChannelsRead;
  /** As `AcceptSessionInput.files`; those of a post come with the post. */
  files?: InputFiles;
  /** The session's parent and the channels its input already asked about. */
  parent: { conversationId: ConversationId; placeObserved?: string[] } | null;
  /** The message behind it; absent when none is, as for a routine's run. */
  origin?: SessionOrigin;
  /** What other turns read to write the message, which `origin` does not carry. */
  readBefore?: ReadBefore;
  /** As `AcceptSessionInput.wokenBy`. */
  wokenBy?: WokenBy;
  /** The terms of a session opened as a task. */
  task?: SessionTask;
  /**
   * A person asked for it, as a bot's message does not: it goes on from the
   * thread's last session, where that one's work ended and they may see it.
   */
  goesOn?: boolean;
  /** The traceparent its first turn links back to: the Slack event's. */
  traceContext?: string;
};

/**
 * A thread's session sharing: a DM is its person's; a private channel's
 * session is its current members', the channel's kind as the binding read it.
 */
export function shareScopeOf(place: {
  dm: boolean;
  channelKind: SurfaceChannelKind | null | undefined;
}): "private" | "private_channel" | undefined {
  if (place.dm) return "private";
  return place.channelKind === "private_channel"
    ? "private_channel"
    : undefined;
}

/**
 * The session the message at `ts` adds a turn to; null when it opens the
 * link's session instead.
 */
export function joinedSession(
  link: SessionLinkRecord,
  ts: string,
): string | null {
  return link.openedByTs === ts ? null : link.sessionId;
}

/**
 * Reads a thread's open link and its session: the one `createSession` made
 * under the link's id when the link never learned it.
 */
export function threadRoutes(
  links: Pick<SessionLinkStore, "find" | "openedSession">,
) {
  return async (
    installationId: string,
    surfaceRef: string,
  ): Promise<ThreadRoute> => {
    const link = await links.find(installationId, surfaceRef);
    if (link !== null && link.revokedAt !== null) return "revoked";
    return {
      link,
      sessionId:
        link === null
          ? null
          : (link.sessionId ?? (await links.openedSession(link))),
    };
  };
}

/** The start of the link's session, going on from `from`; null for anew. */
const startOf = (
  link: SessionLinkRecord,
  opening: ThreadOpening,
  from: ThreadGoneOn | null,
): Parameters<SessionService["createSession"]>[1] => ({
  idempotencyKey: link.id,
  // A reservation given up on meanwhile gets no session.
  threadLinkId: link.id,
  body: {
    agent_release_id: link.releaseId,
    message: opening.message,
    ...(opening.title === undefined ? {} : { title: opening.title }),
    ...(opening.repositoryId === undefined
      ? {}
      : { repository_id: opening.repositoryId }),
  },
  ...(opening.titleFrom === undefined ? {} : { titleFrom: opening.titleFrom }),
  ...(opening.shareScope === undefined
    ? {}
    : { shareScope: opening.shareScope }),
  ...(opening.staysPrivate && { staysPrivate: true }),
  ...(opening.closedToGuests && { closedToGuests: opening.closedToGuests }),
  ...(opening.foundBySearch && { foundBySearch: opening.foundBySearch }),
  ...(opening.files && { files: opening.files }),
  ...(opening.parent && {
    parentConversationId: opening.parent.conversationId,
    ...(opening.parent.placeObserved && {
      placeObserved: opening.parent.placeObserved,
    }),
  }),
  ...(opening.origin && { origin: opening.origin }),
  ...(opening.readBefore && { readBefore: opening.readBefore }),
  ...(opening.wokenBy && { wokenBy: opening.wokenBy }),
  ...(opening.task && { task: opening.task }),
  ...(from && { carry: from }),
  // The Slack thread has its topic already: the next one of a DM gets its own.
  ...(from &&
    opening.shareScope === "private" &&
    opening.parent && { talkId: opening.parent.conversationId }),
  ...(opening.traceContext === undefined
    ? {}
    : { traceContext: opening.traceContext }),
});

/**
 * Which session a chat thread's message goes to, and how: the thread's link
 * is reserved before its session exists, the session is made under the
 * link's id, and a later message adds a turn to the session the link holds.
 */
export function createThreadSessionRouter(deps: {
  links: Pick<
    SessionLinkStore,
    | "find"
    | "reserve"
    | "attachSession"
    | "openedSession"
    | "openingHold"
    | "reopen"
    | "closedSessions"
  >;
  sessions: Pick<
    SessionService,
    "createSession" | "appendMessage" | "endedInSlack"
  >;
  conversations: Pick<
    ConversationStore,
    | "findOrCreateConversation"
    | "findOrCreateThreadTopic"
    | "findOrCreateFloorTopic"
  >;
}) {
  async function conversationOf(
    place: ThreadPlace,
    teamId: string,
    agent: ThreadAgent,
  ): Promise<Conversation | null> {
    if (place.dm && place.personUserId === null) return null;
    return deps.conversations.findOrCreateConversation(
      place.dm
        ? {
            kind: "dm",
            workspaceId: agent.workspaceId,
            agentId: agent.agentId,
            personUserId: place.personUserId as string,
          }
        : {
            kind: "channel",
            workspaceId: agent.workspaceId,
            agentId: agent.agentId,
            teamId,
            channelId: place.channelId,
          },
    );
  }

  /** What the link's session goes on from, as its thread's history says. */
  async function endedBefore(
    caller: Caller,
    link: SessionLinkRecord,
  ): Promise<ThreadGoneOn | null> {
    const [last] = await deps.links.closedSessions(
      link.installationId,
      link.surfaceRef,
    );
    return last === undefined
      ? null
      : await deps.sessions.endedInSlack(caller, last);
  }

  /**
   * Makes the link's session. Where another goes on from the thread's last
   * one already, as one of a DM may on the web, this goes on from that one,
   * or starts anew while its work is open.
   */
  async function create(
    caller: Caller,
    link: SessionLinkRecord,
    opening: ThreadOpening,
  ) {
    let from = opening.goesOn ? await endedBefore(caller, link) : null;
    const askedOf = from?.sessionId;
    for (;;) {
      try {
        return await deps.sessions.createSession(
          caller,
          startOf(link, opening, from),
        );
      } catch (error) {
        if (!(error instanceof ThreadContinued)) throw error;
        from = await deps.sessions.endedInSlack(
          caller,
          error.sessionId,
          askedOf,
        );
      }
    }
  }

  return {
    /** The thread's main conversation; none for a DM with no person. */
    conversationOf,

    /** The thread's topic, in its main conversation. */
    async topicOf(
      place: ThreadPlace,
      teamId: string,
      threadTs: string,
      agent: ThreadAgent,
      found?: Conversation | null,
    ): Promise<ConversationTopicId> {
      const conversation =
        found ?? (await conversationOf(place, teamId, agent));
      if (conversation === null) {
        throw new Error("A Slack DM has no person to take its input");
      }
      const topic = await deps.conversations.findOrCreateThreadTopic(
        conversation.id,
        { teamId, channelId: place.channelId, threadTs },
      );
      return topic.id;
    },

    /** The person's own talk, for a message of a DM in no thread. */
    async floorOf(
      place: ThreadPlace,
      teamId: string,
      agent: ThreadAgent,
      found?: Conversation | null,
    ): Promise<ConversationTopicId> {
      const conversation =
        found ?? (await conversationOf(place, teamId, agent));
      if (conversation?.kind !== "dm") {
        throw new Error("Only a DM with its person has a talk of its own");
      }
      return deps.conversations.findOrCreateFloorTopic(conversation.id, {
        teamId,
        channelId: place.channelId,
      });
    },

    route: threadRoutes(deps.links),

    /** Takes the thread's open link, this message's or another's. */
    async reserveLink(
      input: SessionLinkReservation,
    ): Promise<SessionLinkRecord> {
      return (await deps.links.reserve(input)).link;
    },

    /** Fills the link's session once; the answer is the row as it stands. */
    attach(linkId: string, sessionId: string): Promise<SessionLinkRecord> {
      return deps.links.attachSession(linkId, sessionId);
    },

    /**
     * The session already made under the link's id, the link filled with it;
     * null when none was.
     */
    async made(link: SessionLinkRecord): Promise<string | null> {
      const made = await deps.links.openedSession(link);
      return made === null
        ? null
        : (await deps.links.attachSession(link.id, made)).sessionId;
    },

    /** Who may still be opening the link's session; see the store. */
    openingHold: (link: SessionLinkRecord) => deps.links.openingHold(link),

    /**
     * The link as the message at `ts` finds it. When its opening message gave
     * out before the link learned its session, the session it made is kept,
     * or the opening is handed to this message (`reopened`). Not while its
     * opener is still at it (`held`), nor when the link was just let go
     * (`released`): the message is looked at again.
     */
    async claim(
      link: SessionLinkRecord,
      ts: string,
    ): Promise<
      { link: SessionLinkRecord; reopened: boolean } | "held" | "released"
    > {
      if (link.sessionId !== null || link.openedByTs === ts) {
        return { link, reopened: false };
      }
      const made = await deps.links.openedSession(link);
      if (made !== null) {
        return {
          link: await deps.links.attachSession(link.id, made),
          reopened: false,
        };
      }
      const hold = await deps.links.openingHold(link);
      if (hold !== "free") return hold;
      return { link: await deps.links.reopen(link.id, ts), reopened: true };
    },

    /**
     * Opens the link's session, keyed by the link's id so a retry gets the
     * same one, and answers its id.
     */
    async open(
      caller: Caller,
      link: SessionLinkRecord,
      opening: ThreadOpening,
    ): Promise<string> {
      const created = await create(caller, link, opening);
      const attached = await deps.links.attachSession(
        link.id,
        created.session_id,
      );
      if (attached.sessionId !== created.session_id) {
        throw new Error(
          `Slack thread ${link.id} already holds another session`,
        );
      }
      return created.session_id;
    },

    /** Adds the message as a turn of the session the link holds. */
    append(
      caller: Caller,
      sessionId: string,
      input: Parameters<SessionService["appendMessage"]>[2],
    ): ReturnType<SessionService["appendMessage"]> {
      return deps.sessions.appendMessage(caller, sessionId, input);
    },
  };
}

export type ThreadSessionRouter = ReturnType<typeof createThreadSessionRouter>;
