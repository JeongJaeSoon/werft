import type {
  AnswerChannelsRead,
  ConversationId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import { withFoundBefore } from "../sessions/index.ts";
import type { ToldChannels } from "../sessions/ports/session-unit-of-work.ts";
import type { ChannelReadGate } from "./channel-read-gate.ts";
import type { ConversationTaskDraft } from "./conversation-tasks.ts";
import type { StoredSourceSet } from "./source-sets.ts";
import type {
  AuthorStanding,
  CarriedAuthors,
  ReadBefore,
} from "./text-authors.ts";

/**
 * A web turn's task whose message does not itself say what to do. Its person
 * is shown a draft and starts it; the session gets the text they accepted.
 */
export type WebTaskDrafted = {
  /** The draft as its person was shown it; null before that. */
  shown: { body: string; acceptedBody: string | null } | null;
  /** All it may be made of: as it was when it was shown, once it was. */
  sources: StoredSourceSet;
  /** The topic's turns up to its own that read a channel or the agent's work. */
  readIn: ConversationTurnId[];
};

/** The draft as its person reads and accepts it: the goal, then its end. */
export const webTaskDraftText = ({ goal, doneWhen }: ConversationTaskDraft) =>
  `${goal.trim()}\n\n${doneWhen.trim()}`;

/**
 * Starts a draft with the text its person accepted. `conflict`: the draft is
 * not the one they were shown, its sources have changed, or it was started
 * with another text or ended; the same text again is `started` again.
 */
export type WebTaskDraftStart = (request: {
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  requesterUserId: string;
  turnId: ConversationTurnId;
  /** The draft as they were shown it. */
  draft: string;
  text: string;
}) => Promise<"started" | "conflict" | "not_found">;

/** What a session opened from a draft is told of where its words came from. */
export type WebTaskCarried = {
  readBefore: ReadBefore;
  closedToGuests?: ToldChannels;
  foundBySearch?: AnswerChannelsRead;
};

/**
 * What a session opened now from the draft carries of its sources; null where
 * it may not be opened from them: they are more than a session can be told of,
 * what a turn read may no longer be told, or `mayRead` says no.
 */
export async function webTaskCarried(
  deps: {
    channelReads: Pick<ChannelReadGate, "standing">;
    carriedAuthors: CarriedAuthors;
  },
  agent: { workspaceId: string; agentId: string },
  { sources, readIn }: WebTaskDrafted,
  mayRead: (standings: readonly AuthorStanding[]) => Promise<boolean>,
): Promise<WebTaskCarried | null> {
  if (sources.overflow) return null;
  const reads = await Promise.all(
    readIn.map((turnId) => deps.channelReads.standing(turnId)),
  );
  if (reads.some(({ open }) => !open)) return null;
  const standings = await deps.carriedAuthors(agent, sources);
  if (!(await mayRead(standings))) return null;
  const told = reads.map(({ channels }) => channels);
  const found = reads.reduce<AnswerChannelsRead | null>(
    (all, read) => withFoundBefore(all, read.found),
    null,
  );
  return {
    readBefore: { sources, restsOn: sources, standings },
    ...(reads.some(({ elsewhere }) => elsewhere) && {
      closedToGuests: {
        channels: told.includes(null)
          ? null
          : [...new Set(told.flatMap((channels) => channels ?? []))],
      },
    }),
    ...(found && { foundBySearch: found }),
  };
}
