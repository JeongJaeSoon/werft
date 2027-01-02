import {
  type MessageIntake,
  type ReadBefore,
  readMessageOrigin,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
  type TextAuthor,
  turnSources,
} from "@werft-ai/platform";
import {
  anyHeardUnknown,
  directSourceEditedSince,
  floorTopicOf,
  lockedDeletedSource,
  lockedTopicHidden,
  newTurnSources,
  takeSlackTurnInput,
  takeWords,
  taskRequestInput,
  threadOfSession,
  workTurnEnded,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { turnsOfRunsReads } from "../routines/index.ts";
import type { SessionInputParticipation } from "../sessions/index.ts";
import { attachAskedSession } from "./account-ask-pass.ts";
import { takenUpStands } from "./connection-wait-rule.ts";
import {
  channelEmergencyStopped,
  lockChannelBindingsBeforeSession,
  sessionHeld,
} from "./emergency-stop-hold.ts";
import { holdEndedThread, linkEndedThread } from "./ended-threads.ts";
import { m1GateOpenForWrite } from "./m1-judgments.ts";
import { linkTaskEnded, reservationReleased } from "./session-link-openers.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";
import {
  authorsReadBefore,
  recordSlackPostAuthors,
  textAuthorsFor,
  touchSlackPostAuthors,
} from "./slack-post-authors.ts";

/**
 * Who wrote what an input carries beside its own message, its posts' authors
 * kept first. The session's earlier turns keep theirs. With the marks of the
 * posts held.
 */
async function textAuthorsOfIntake(
  tx: Database,
  workspaceId: string | null | undefined,
  intake: MessageIntake | undefined,
): Promise<TextAuthor[]> {
  if (intake === undefined || workspaceId == null) return [];
  await recordSlackPostAuthors(tx, workspaceId, intake.written ?? []);
  if (intake.sources == null) return [];
  const { sources, standings } = intake;
  const { direct, inherited } = sourceSetOf(sources);
  await touchSlackPostAuthors(tx, workspaceId, [...direct, ...inherited]);
  return textAuthorsFor(tx, { workspaceId, sources, standings });
}

/**
 * Whether an input's sources go past the posts it is made of itself, as an
 * emoji's are the asking and the message it is on.
 */
const carriesWhatWasRead = (sources: StoredSourceSet | null | undefined) =>
  sources !== undefined &&
  (sources === null || sources.inherited.length > 0 || !!sources.overflow);

/** What the input's words rest on that the input does not carry itself. */
const restedOn = (readBefore: unknown): StoredSourceSet | undefined =>
  (readBefore as ReadBefore | undefined)?.restsOn;

/**
 * What a first turn is given to rest on: what its message carries, and behind
 * it what was read before, as the words a thread goes on from.
 */
function startsFrom(
  carried: StoredSourceSet | null,
  before: StoredSourceSet | undefined,
): StoredSourceSet | null {
  if (carried === null || before === undefined)
    return carried ?? before ?? null;
  const own = sourceSetOf(carried);
  return storedSourceSet(
    turnSources({
      direct: own.direct,
      earlier: [{ ...own, direct: [] }, sourceSetOf(before)],
    }),
  );
}

/**
 * Slack's part in the acceptance of a session's input: the checks, locks and
 * rows the acceptance had for an input from Slack, each where it was.
 */
export const slackSessionInputParticipation: SessionInputParticipation<MessageIntake> =
  {
    // A Slack message's origin only: another surface's place is none that
    // turns.slack_message may hold.
    readOrigin(origin) {
      const read = readMessageOrigin(origin);
      return read === null
        ? null
        : {
            place: read.message,
            carriesSources: carriesWhatWasRead(read.intake.sources),
            part: read.intake,
          };
    },

    async startRefused(
      tx,
      { workspaceId, releaseId, task, from, inThread, readBefore },
    ) {
      const message = from?.place;
      const topicId =
        from?.part.topic?.topicId ??
        (readBefore as ReadBefore | undefined)?.asked?.topicId;
      // Hidden since the turn that opens it: nothing starts, nor says why.
      if (topicId !== undefined && (await lockedTopicHidden(tx, topicId))) {
        return "emergency_stopped";
      }
      // Each whole: one that lists too much for a turn is still looked for.
      const carried = [from?.part.sources, restedOn(readBefore)].flatMap(
        (set) => set ?? [],
      );
      const place = message ?? inThread;
      if (
        place === undefined &&
        carried.length === 0 &&
        task.taskTurnId === undefined
      ) {
        return null;
      }
      // A Slack message deleted before its session was made makes none,
      // nor any message what was handed on with it rests on.
      if (
        workspaceId &&
        (await lockedDeletedSource(tx, {
          workspaceId,
          sessionId: null,
          throughTurn: null,
          sources: {
            direct: [
              ...(message === undefined
                ? []
                : [
                    {
                      team_id: message.team_id,
                      channel_id: message.channel_id,
                      ts: message.ts,
                    },
                  ]),
              ...carried.flatMap(({ direct }) => direct),
            ],
            inherited: carried.flatMap(({ inherited }) => inherited),
          },
        })) !== null
      ) {
        return "source_deleted";
      }
      if (task.taskTurnId !== undefined) {
        return (await workTurnEnded(tx, task.taskTurnId, "opened"))
          ? "conflict"
          : null;
      }
      if (place === undefined) return null;
      // The binding's lock is the last this refusal waits for.
      if (
        releaseId !== undefined &&
        (await channelEmergencyStopped(tx, {
          releaseId,
          teamId: place.team_id,
          channelId: place.channel_id,
        }))
      ) {
        return "emergency_stopped";
      }
      return task.threadLinkId !== undefined &&
        (await linkTaskEnded(tx, task.threadLinkId))
        ? "conflict"
        : null;
    },

    async startSources(tx, { workspaceId, sessionId, from, readBefore }) {
      // A task's first input carries what its conversation turn read; one with
      // no message behind it, the posts its words rest on.
      const wordsOf =
        from?.part.wordsOf ?? (readBefore as ReadBefore | undefined)?.wordsOf;
      return {
        callerUnknown: await anyHeardUnknown(tx, wordsOf ? [wordsOf] : []),
        sources:
          from?.part.sources !== undefined
            ? startsFrom(from.part.sources, restedOn(readBefore))
            : await newTurnSources(tx, {
                sessionId,
                slackMessage: from?.place ?? null,
                carried: restedOn(readBefore) ?? null,
              }),
        textAuthors: [
          ...(await textAuthorsOfIntake(tx, workspaceId, from?.part)),
          ...(readBefore === undefined || workspaceId == null
            ? []
            : await authorsReadBefore(
                tx,
                workspaceId,
                readBefore as ReadBefore,
              )),
        ],
        talkBefore:
          from?.part.talkBefore ??
          (readBefore as ReadBefore | undefined)?.talkBefore,
      };
    },

    async openThread(tx, talkId, sessionId) {
      await threadOfSession(tx, await floorTopicOf(tx, talkId), sessionId);
    },

    async attachLink(tx, { linkId, sessionId }) {
      const link = await createPostgresSessionLinkStore(tx).attachSession(
        linkId,
        sessionId,
      );
      if (link.sessionId !== sessionId) {
        throw new Error(`Slack thread ${linkId} already holds another session`);
      }
    },

    holdThread: holdEndedThread,
    linkThread: linkEndedThread,

    attachAsked: attachAskedSession,

    async takeWords(tx, sessionId, of) {
      if (of === undefined) return;
      const found = await turnsOfRunsReads(tx, of.routines ?? []);
      const turns = [...(of.turns ?? []), ...found];
      await takeWords(tx, { sessionId, by: "queued" }, { ...of, turns });
    },

    async handedOnEnded(tx, from) {
      return (
        from.conversationTurnId !== undefined &&
        (await workTurnEnded(tx, from.conversationTurnId, "routed"))
      );
    },

    threadLinkGone: reservationReleased,
    linkTaskEnded,
    turnTaskEnded: (tx, turnId) => workTurnEnded(tx, turnId, "opened"),

    async lockBeforeSession(tx, { sessionId, from }) {
      const origin = from.origin;
      if (origin?.part.topic?.judgment !== undefined) {
        await lockChannelBindingsBeforeSession(tx, {
          sessionId,
          channelId: origin.place.channel_id,
        });
      }
    },

    // An owner stopped the agent in the session's channel, or hid the
    // session: nothing goes in, a continuation included, until it is undone.
    sessionHeld,

    async goesOnStopped(tx, from) {
      const id = from.origin?.part.connectionWaitId;
      return id !== undefined && !(await takenUpStands(tx, id));
    },

    async inputSources(tx, { workspaceId, sessionId, from, readBefore }) {
      // The turn would carry a source Slack deleted: its own message, one an
      // earlier turn of the session came from, or one the conversation turn
      // that handed it on read.
      const sources = await newTurnSources(tx, {
        sessionId,
        slackMessage: from?.origin?.place ?? null,
        carried: from?.origin?.part.sources ?? restedOn(readBefore) ?? null,
      });
      if (
        workspaceId !== null &&
        (await lockedDeletedSource(tx, {
          workspaceId,
          sessionId,
          sources,
          throughTurn: null,
        })) !== null
      ) {
        return { deleted: true };
      }
      return {
        deleted: false,
        given: {
          sources,
          textAuthors: await textAuthorsOfIntake(
            tx,
            workspaceId,
            from?.origin?.part,
          ),
          ownMessageLength: from?.origin?.part.ownMessageLength,
        },
      };
    },

    directSourceEditedSince,

    /** Takes a Slack turn's message as its topic's input, beside the turn. */
    async takeInput(tx, { workspaceId, agentOf, sessionId, sequence, from }) {
      const slackInput = from?.part.topic;
      if (from === undefined || slackInput === undefined) return;
      const slackMessage = from.place;
      const agentId = await agentOf();
      if (!workspaceId || agentId === null) {
        throw new Error(
          "a Slack input needs its session's workspace and agent",
        );
      }
      // M1's judgment is asked for only past the whole gate, in the turn's own
      // transaction under the agent's lock.
      const judgment =
        slackInput.judgment !== undefined &&
        (await m1GateOpenForWrite(tx, {
          workspaceId,
          agentId,
          teamId: slackMessage.team_id,
          channelId: slackMessage.channel_id,
        }))
          ? slackInput.judgment
          : undefined;
      await takeSlackTurnInput(
        tx,
        { workspaceId, agentId, teamId: slackMessage.team_id },
        {
          topicId: slackInput.topicId,
          channelId: slackMessage.channel_id,
          ts: slackMessage.ts,
          turn: { sessionId, sequence },
          engagement: slackInput.engagement,
          ...(judgment === undefined ? {} : { judgment }),
          ...(slackInput.carried === undefined
            ? {}
            : { carried: slackInput.carried }),
          ...(slackInput.ownInboundEventId === undefined
            ? {}
            : { ownInboundEventId: slackInput.ownInboundEventId }),
        },
      );
    },

    async taskInput(tx, { releaseId, from, readBefore }) {
      if (from === undefined) {
        const asked = (readBefore as ReadBefore | undefined)?.asked;
        if (asked === undefined) {
          throw new Error("a task session needs the message it came from");
        }
        return asked.inputId;
      }
      return taskRequestInput(tx, {
        agentReleaseId: releaseId,
        message: from.place,
      });
    },
  };
