import {
  type AnswerResume,
  type ConversationId,
  type ConversationInputId,
  type ConversationJudgmentId,
  type ConversationTopicId,
  copiesMessage,
  EGRESS_EXCHANGES_AT_ONCE,
  type JudgmentGrade,
  type JudgmentVoidedReason,
  type M1SummaryOutcome,
  type TaskProposalId,
  type TaskProposalStartResult,
} from "@werft-ai/contracts";
import { delayOrAbort, startPolling } from "../polling.ts";
import type { ConversationTurnWakeup } from "./conversation-turns.ts";
import {
  batchChannelOf,
  type ClosedJudgmentBatch,
  type JudgmentBatch,
  type JudgmentBatchChannel,
  type JudgmentBatchJudge,
  type JudgmentBatchRun,
  type JudgmentBatchStore,
  judgeClosedBatch,
  OVERHEARD_FRESH_MS,
} from "./judgment-batches.ts";
import {
  M1_RECHECK_MS,
  type M1Judge,
  type M1Judgment,
  type M1Post,
  type M1Record,
  type M1Subject,
  type M1SummaryDraft,
  type M1Wait,
  summaryTextFits,
} from "./m1-judge.ts";
import { namesOnlyOthers } from "./named-in-post.ts";
import {
  type NoOpenQuestion,
  type OpenQuestions,
  openQuestionTo,
} from "./open-question.ts";
import type {
  ChannelSummaryWriteResult,
  NewChannelSummaryLine,
} from "./ports/channel-summary-store.ts";
import type { SummaryFolder } from "./summary-folds.ts";

/** The channel a judgment is in. */
export type M1Place = {
  workspaceId: string;
  agentId: string;
  teamId: string;
  channelId: string;
};

/** A reply waiting for its judgment, taken by one judge. */
export type ClaimedReplyJudgment = {
  id: ConversationJudgmentId;
  subject: M1Subject;
  /** Held in the buffer with its text: no session's turn took the reply. */
  held?: boolean;
  /** A person called the agent in the reply's thread, by a mention before it. */
  called?: boolean;
  /** The agent's own bot users in the reply's Slack team. */
  botUserIds?: readonly string[];
  /** As JudgmentBatch's: when the claim's channel marks were done. */
  readAt?: string;
  /**
   * Till when the reply waits for its judgment: past it the store gives it
   * up unjudged, so its judgment waits no longer.
   */
  freshTill: Date;
  /**
   * The last ledger attempt of the reply's judgment calls so far, from a
   * judgment that waited out its claim; its judgment again calls on past it.
   */
  lastAttempt?: number;
  /**
   * Which claim this is. Its write names it: a claim let go since (a dead
   * judge's is, after two minutes) makes a late write change nothing.
   */
  claim?: string;
  /** Who sent the reply, as Slack names them: a reply held in the buffer. */
  replier?: string;
  /**
   * What an earlier claim's judgment of the reply came to, kept by
   * `keepUnread`: it is not judged again.
   */
  unread?: M1Record;
};

/** A post a judgment read, with the text it read and that text's edit time. */
export type M1ReadPost = Pick<
  M1Post,
  "inputId" | "ts" | "body" | "editedAt" | "editMark"
>;

/**
 * What a batch's write found. `voided`: a post the model read was deleted or
 * edited while it ran, so a voided row was written in place of the result;
 * `remaining` are the judged posts still there, with their text now, for the
 * one judgment again (none once it was `final`, when their buffered rows went
 * too).
 */
export type M1BatchWrite =
  | { outcome: "written"; judgmentId: ConversationJudgmentId }
  | { outcome: "closed" }
  | {
      outcome: "voided";
      reason: JudgmentVoidedReason;
      remaining: M1ReadPost[];
      /** When the remaining posts were read again, for that judgment's write. */
      readAt: string;
    };

/**
 * What a reply's write found. `voided` with `rejudge`: the reply waits
 * for one judgment again on that text (its buffered text now, or the text
 * read when only its context was deleted); with null, the reply's row is
 * now the voided record.
 */
export type M1ReplyWrite =
  | "written"
  | "dropped"
  /** Waited out, a person's reply in a thread the agent took part in: back in line, unjudged and uncounted. */
  | "released"
  | {
      voided: JudgmentVoidedReason;
      rejudge: (Pick<M1Post, "body" | "editMark"> & { readAt: string }) | null;
    };

/**
 * Where M1's records go. Each write asks the switch and the channel's sharing
 * again, under the agent's row: closed, nothing is written. A judged result is
 * written only if no message it read was deleted or edited since.
 */
export interface M1JudgmentStore {
  /** Asked right before each call. */
  gateOpen(place: M1Place): Promise<boolean>;
  /**
   * Adds a batch judgment's line to its channel's summary if the summary is
   * at `expectedVersion`, in a transaction of its own under the gate;
   * `gate_closed`, writing nothing, when the gate has closed;
   * `channel_gone` when any agent's binding of the channel is gone, as a
   * delete of the channel removes the summary every agent shares.
   */
  writeSummaryLine(
    batch: JudgmentBatch,
    line: NewChannelSummaryLine & { expectedVersion: number },
  ): Promise<
    | ChannelSummaryWriteResult
    | { outcome: "gate_closed" }
    | { outcome: "channel_gone" }
  >;
  /**
   * Writes a batch's record and removes the buffered messages it judged;
   * `closed`, writing and removing nothing, when the gate has closed.
   * `final`: the judgment again, whose voiding removes the batch's buffered
   * posts but those in `left`, which the context had no room for.
   */
  recordBatch(
    batch: JudgmentBatch,
    record: M1Record,
    judged: readonly M1ReadPost[],
    options?: {
      final?: boolean;
      readAt?: string;
      left?: readonly ConversationInputId[];
    },
  ): Promise<M1BatchWrite>;
  /**
   * Removes the buffered posts of a catch-up batch its call read, once its
   * line is written; none when the gate has closed. It writes no record: a
   * catch-up judges nothing. `unjudged`: they go with no line, so they are
   * added to the channel's unjudged tally. Returns how many went.
   */
  dropCaughtUp(
    batch: JudgmentBatch,
    posts: readonly ConversationInputId[],
    options?: { unjudged?: boolean },
  ): Promise<number>;
  /**
   * Gives up the replies that waited past the buffer's time or whose judge
   * died, then takes the oldest waiting one with the other replies waiting
   * in its thread, oldest first: one judge takes a thread's replies, and
   * none of a thread whose earlier reply another judge holds. Empty when
   * none waits; turns running take nothing from it. `skip`: channels not to
   * take from.
   */
  claimReplies(options?: {
    now?: Date;
    skip?: readonly JudgmentBatchChannel[];
  }): Promise<ClaimedReplyJudgment[]>;
  /**
   * Whether the work of a reply held for its judgment (`m1_to_task`) is closed
   * now: its speak is then the unasked turn a closed work's reply gets. False
   * for any other record.
   */
  heldWorkClosed(id: ConversationJudgmentId): Promise<boolean>;
  /**
   * The answer the judgment decided on has started, or there is none to start:
   * its post's text, held till now, goes. A judgment that spoke whose answer
   * is not told of here within a minute is taken for lost.
   */
  answerStarted(id: ConversationJudgmentId): Promise<void>;
  /**
   * Has every lost answer's post judged again, on its text and its thread as
   * they are now, until ANSWER_RESUME_MS from the post; one deleted, too late
   * or with no text left is given up. How many ended how.
   */
  resumeAnswers(options?: {
    now?: Date;
  }): Promise<Partial<Record<AnswerResume, number>>>;
  /**
   * Keeps a judgment that could not be read on its reply, which waits on till
   * its thread's others are judged. Whoever holds the claim by then: the next
   * claim of the reply brings it as `unread`, unless the reply was edited
   * after `editMark`.
   */
  keepUnread(
    id: ConversationJudgmentId,
    record: M1Record,
    editMark: string | null,
  ): Promise<void>;
  /**
   * Writes a reply's record, or drops its row when `record` is null or the
   * gate has closed; a held reply's text goes either way, unless it waits
   * for its judgment again. `read`: the text the judgment read. `final`:
   * the judgment again, which is not repeated. `waitedOut`, with no record:
   * its judgment waited till the reply was worth none, so it is given up as
   * a reply never claimed in time is, and the other claimed replies of its
   * thread, named as its row may be gone, wait unclaimed again. A person's
   * reply in a thread the agent took part in is never given up so: it waits
   * unclaimed again at its place in line (`released`), not taken before
   * `askAgainAt`.
   */
  finishReply(
    id: ConversationJudgmentId,
    record: M1Record | null,
    options?: {
      read?: Pick<M1Post, "body" | "editMark">;
      final?: boolean;
      readAt?: string;
      /** The claim's, as claimed: `released`, nothing written, when it is no longer the row's. */
      claim?: string;
      /** Written all the same when the claim was let go and none has it since. */
      letGo?: true;
      waitedOut?: Pick<M1Subject, "agentId" | "topicId"> & {
        askAgainAt?: Date;
      };
    },
  ): Promise<M1ReplyWrite>;
  /**
   * Gives back, till `until`, a reply's thread's call place while its
   * judgment waits out the provider's 429 or line: a turn may be handed out
   * meanwhile.
   */
  waiting(on: M1Waiting, until: Date): Promise<void>;
  /**
   * Takes it back once the wait is over. False, holding nothing more: a
   * turn of the reply's thread was handed out since its claim (a thread
   * takes one call at a time, the turn goes first, and it read the thread
   * since). Then the thread's other claimed replies wait unclaimed again.
   */
  waited(on: M1Waiting, line?: { now?: Date }): Promise<boolean>;
}

/** The batch or the claimed reply a judgment waits on. */
export type M1Waiting =
  | { batch: JudgmentBatch["id"] }
  | { reply: ConversationJudgmentId };

/**
 * Told once a judgment has given back what it holds and begun a wait: who
 * runs it need keep no place for it meanwhile.
 */
type M1WaitBegun = (on: M1Waiting) => void;

/**
 * A judgment's wait on the store, till `till`. `lost`: what it gave back
 * went to a turn of its thread, so it ended without another call and holds
 * nothing.
 */
function waitOn(
  store: Pick<M1JudgmentStore, "waiting" | "waited">,
  on: M1Waiting,
  till: Date,
  begun: M1WaitBegun | undefined,
): M1Wait & { lost: boolean } {
  const wait = {
    lost: false,
    till,
    async start(until: Date) {
      await store.waiting(on, until);
      begun?.(on);
    },
    async resume() {
      const back = await store.waited(on);
      wait.lost = !back;
      return back;
    },
  };
  return wait;
}

/**
 * Till when a batch is worth a judgment: as long as its newest post is
 * fresh, as a batch not closed by then is dropped unjudged.
 */
const batchFreshTill = (batch: JudgmentBatch) =>
  new Date(
    Math.max(...batch.inputs.map((input) => input.receivedAt.getTime())) +
      OVERHEARD_FRESH_MS,
  );

const subjectOfBatch = (batch: JudgmentBatch): M1Subject => ({
  grade: "buffer_m1",
  workspaceId: batch.workspaceId,
  agentId: batch.agentId,
  conversationId: batch.conversationId,
  teamId: batch.teamId,
  channelId: batch.channelId,
  topicId: null,
  key: batch.id,
  posts: batch.inputs.map(
    (input): M1Post => ({
      inputId: input.inputId,
      ts: input.ts,
      body: input.body,
      receivedAt: input.receivedAt,
      editedAt: input.editedAt ?? null,
      editMark: input.editMark,
      sources: [
        {
          inputId: input.inputId,
          place: {
            teamId: batch.teamId,
            channelId: batch.channelId,
            ts: input.ts,
          },
        },
      ],
    }),
  ),
});

/**
 * A judgment that spoke, as its record was written: the post it answers, whose
 * text is the unasked turn's instruction and whose thread is where the turn
 * answers, and the other posts it judged, or the thread's earlier replies left
 * to its answer, given to the turn as reference alone. Texts as the judgment
 * read them.
 */
export type M1Spoken = {
  judgmentId: ConversationJudgmentId;
  /** What it judged: a batch of channel posts, or one reply. */
  grade: JudgmentGrade;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  teamId: string;
  channelId: string;
  target: {
    inputId: ConversationInputId;
    topicId: ConversationTopicId;
    ts: string;
    body: string;
  };
  context: { ts: string; body: string }[];
  /**
   * By The Way: a question asked in the thread of work going on
   * (`m1_to_task`, `btw`). A person waits on it, so its turn waits in line as
   * a mention's does.
   */
  btw?: true;
  /** Till when an overheard post's answer may start. */
  answerBy?: Date;
};

/**
 * Makes the agent's unasked turn of a judgment that spoke, once its rollout
 * is on; under `shadow` nothing is made. Whatever it does is the record's:
 * a failure here leaves the judgment as written.
 */
export interface M1Speaker {
  speak(spoken: M1Spoken): Promise<void>;
}

/** Writes a summary line tries at most this many times. */
export const M1_SUMMARY_WRITE_ATTEMPTS = 3;

/**
 * Adds a batch judgment's summary line: not one that copies a message the call
 * read; on a lost version compare, again on the version the loss names, adding
 * only this line, up to M1_SUMMARY_WRITE_ATTEMPTS. Its sources are resolved off
 * rows the batch's buffer drop has not yet removed, as the record is written
 * after it. Null: the gate closed.
 */
export async function writeM1SummaryLine(
  store: Pick<M1JudgmentStore, "writeSummaryLine">,
  batch: JudgmentBatch,
  draft: M1SummaryDraft,
): Promise<M1SummaryOutcome | null> {
  return (await writeLine(store, batch, draft)).outcome;
}

/** As writeM1SummaryLine, with the sources a skipped line read since deleted. */
async function writeLine(
  store: Pick<M1JudgmentStore, "writeSummaryLine">,
  batch: JudgmentBatch,
  draft: M1SummaryDraft,
): Promise<{
  outcome: M1SummaryOutcome | null;
  deleted: readonly ConversationInputId[];
}> {
  const done = (outcome: M1SummaryOutcome | null) => ({ outcome, deleted: [] });
  if (!summaryTextFits(draft.text)) return done("invalid");
  if (copiesMessage(draft.text, draft.messages)) return done("copied");
  let expectedVersion = draft.expectedVersion;
  for (let attempt = 1; attempt <= M1_SUMMARY_WRITE_ATTEMPTS; attempt += 1) {
    const result = await store.writeSummaryLine(batch, {
      text: draft.text,
      sources: draft.sources,
      expectedVersion,
    });
    switch (result.outcome) {
      case "gate_closed":
        return done(null);
      case "channel_gone":
        return done("channel_gone");
      case "written":
        return result.lineIds.length > 0
          ? done("written")
          : { outcome: "skipped", deleted: result.deleted };
      case "conflict":
        expectedVersion = result.version;
        continue;
      default:
        return done("invalid");
    }
  }
  return done("lost");
}

type VoidLogger = {
  info?(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn?(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

const logVoided = (
  logger: VoidLogger | undefined,
  record: M1Record,
  reason: JudgmentVoidedReason,
) => logger?.info?.("M1 judgment voided", { call_key: record.callKey, reason });

/**
 * Closed batches judged by M1: each summary line written, then each record,
 * then the messages it judged removed. One the channel's concurrency cap
 * stopped keeps its messages for the next batch. A result voided because a
 * message it read was deleted or edited meanwhile is judged once more on what
 * is left, with the new text; none left, nothing is called again. A batch that
 * added a line folds the summary, once its record is written, if the line took
 * it past its cap. A judgment with no answer (its call failed or was not made,
 * or it waited past OVERHEARD_FRESH_MS) removes nothing: its messages stay in
 * the batch for a catch-up. One that answers past OVERHEARD_FRESH_MS of the
 * post it would speak to makes no unasked turn; its line and record stand.
 */
export function createM1BatchJudge(deps: {
  judge: Pick<M1Judge, "judge" | "catchUp" | "namingBots">;
  store: Pick<
    M1JudgmentStore,
    | "recordBatch"
    | "writeSummaryLine"
    | "answerStarted"
    | "waiting"
    | "waited"
    | "dropCaughtUp"
  >;
  folder?: Pick<SummaryFolder, "fold">;
  speaker?: M1Speaker;
  logger?: VoidLogger;
  onWait?: M1WaitBegun;
  clock?: () => number;
}): JudgmentBatchJudge {
  const clock = deps.clock ?? Date.now;
  const fold = async (batch: JudgmentBatch) => {
    if (deps.folder === undefined) return;
    try {
      const folded = await deps.folder.fold(batch);
      if (folded !== "within_cap") {
        deps.logger?.info?.("Channel summary fold", { outcome: folded });
      }
    } catch (error) {
      deps.logger?.warn?.("Channel summary fold failed", {
        error,
      });
    }
  };
  const ids = (posts: readonly M1Post[]) => posts.map((post) => post.inputId);
  // A batch that spoke: its turn answers the post it named, in that post's
  // thread, the rest of what it judged as reference.
  const speakOf = async (
    batch: JudgmentBatch,
    posts: readonly M1Post[],
    record: M1Record,
    judgmentId: ConversationJudgmentId,
  ) => {
    const target = spokenTarget(record, posts);
    const input = batch.inputs.find((each) => each.inputId === target?.inputId);
    if (target === null || input === undefined) return;
    await startAnswer(deps, judgmentId, async () => {
      if (deps.speaker === undefined) return;
      // Nobody waits on an overheard post: said this late, an answer comes
      // after the talk has moved on, as the turn's own lease holds. Counted
      // from its receipt, as the judgment's wait is (batchFreshTill).
      const answerBy = new Date(
        input.receivedAt.getTime() + OVERHEARD_FRESH_MS,
      );
      if (clock() > answerBy.getTime()) {
        deps.logger?.info?.("Late judgment makes no unasked turn", {
          judgment_id: judgmentId,
        });
        return;
      }
      const refs = new Set(record.refs);
      await deps.speaker.speak({
        judgmentId,
        grade: "buffer_m1",
        workspaceId: batch.workspaceId,
        agentId: batch.agentId,
        conversationId: batch.conversationId,
        teamId: batch.teamId,
        channelId: batch.channelId,
        target: {
          inputId: target.inputId,
          topicId: input.topicId,
          ts: target.ts,
          body: target.body,
        },
        context: posts
          .filter((post) => post !== target && refs.has(post.ts))
          .map((post) => ({ ts: post.ts, body: post.body })),
        answerBy,
      });
    });
  };
  // The posts a voided write found still there, with their text now.
  const readAgain = (posts: readonly M1Post[], now: readonly M1ReadPost[]) => {
    const byInput = new Map(posts.map((post) => [post.inputId, post]));
    return now.flatMap((post) => {
      const read = byInput.get(post.inputId);
      return read === undefined ? [] : [{ ...read, ...post }];
    });
  };
  /**
   * The batch without its posts that name other agents or bots alone, those
   * recorded and gone; looked at once more when one was edited meanwhile.
   */
  const withoutNamingBots = async (batch: JudgmentBatch) => {
    let subject = subjectOfBatch(batch);
    let { readAt } = batch;
    for (const final of [false, true]) {
      const naming = await deps.judge.namingBots(subject);
      if (naming === null) break;
      const taken = new Set(ids(naming.posts));
      const rest = subject.posts.filter((post) => !taken.has(post.inputId));
      const written = await deps.store.recordBatch(
        batch,
        naming.record,
        naming.posts,
        {
          final,
          left: ids(rest),
          ...(readAt === undefined ? {} : { readAt }),
        },
      );
      if (written.outcome !== "voided") {
        subject = { ...subject, posts: rest };
        break;
      }
      const again = readAgain(naming.posts, written.remaining);
      subject = {
        ...subject,
        posts: [...rest, ...again].sort((a, b) => Number(a.ts) - Number(b.ts)),
      };
      readAt = written.readAt;
    }
    return { subject, readAt };
  };
  return {
    async judge(batch) {
      let { subject, readAt } = await withoutNamingBots(batch);
      if (subject.posts.length === 0) return { modelCalled: false, left: [] };
      let modelCalled = false;
      let lineWritten = false;
      const left: M1Post[] = [];
      for (const rejudge of [false, true]) {
        const wait = waitOn(
          deps.store,
          { batch: batch.id },
          batchFreshTill(batch),
          deps.onWait,
        );
        const judgment = await deps.judge.judge(subject, { rejudge, wait });
        modelCalled ||= judgment.modelCalled;
        left.push(...judgment.left);
        // Waited till no answer is worth saying: what it judged stays in the
        // batch, for a catch-up.
        if (judgment.waitedOut) break;
        let { record } = judgment;
        if (record === null) break;
        if (
          record.verdict.outcome === "not_called" &&
          record.verdict.reason === "concurrency_limited"
        ) {
          await deps.store.recordBatch(batch, record, []);
          return {
            modelCalled,
            left: ids([...subject.posts, ...left]),
            deferred: true,
          };
        }
        // No answer read them: recorded, and they stay for a catch-up.
        if (record.verdict.outcome !== "judged") {
          await deps.store.recordBatch(batch, record, []);
          break;
        }
        // Each call's own line; a voided record keeps none, and its line,
        // made from a message since deleted or edited, has gone with it.
        if (judgment.summary && record.verdict.outcome === "judged") {
          record = {
            ...record,
            summary: await writeM1SummaryLine(
              deps.store,
              batch,
              judgment.summary,
            ),
          };
          lineWritten ||= record.summary === "written";
        }
        const refs = new Set(record.refs);
        const written = await deps.store.recordBatch(
          batch,
          record,
          subject.posts.filter((post) => refs.has(post.ts)),
          {
            // One that lost its wait holds no place to be judged again with.
            final: rejudge || wait.lost,
            left: ids(left),
            ...(readAt === undefined ? {} : { readAt }),
          },
        );
        if (written.outcome === "written") {
          await speakOf(batch, subject.posts, record, written.judgmentId);
        }
        if (written.outcome !== "voided") break;
        logVoided(deps.logger, record, written.reason);
        // Voided again: the store dropped what it judged; what the context
        // had no room for goes to the next batch.
        if (rejudge || wait.lost) {
          if (lineWritten) await fold(batch);
          return { modelCalled, left: ids(left) };
        }
        if (written.remaining.length === 0) break;
        readAt = written.readAt;
        subject = {
          ...subject,
          posts: readAgain(subject.posts, written.remaining),
        };
      }
      if (lineWritten) await fold(batch);
      return { modelCalled, left: ids(left) };
    },
    // Its posts stay in the batch unless the call read them and its line is
    // in the summary, or it found nothing worth keeping: one not written
    // (copied, invalid, lost, skipped) leaves them for the next catch-up,
    // which reads them again. A skipped line read a message deleted or edited
    // since: the deleted ones go, as another agent's delete of the records
    // leaves this one's buffered row, which would skip every line again; the
    // edited ones stay, read again by their new text. A channel gone takes
    // them, counted unjudged. It makes no M1 call, so `modelCalled` is false.
    async catchUp(batch) {
      const caught = await deps.judge.catchUp(subjectOfBatch(batch));
      if (caught.outcome !== "caught_up") {
        if (caught.outcome === "not_caught_up") {
          deps.logger?.info?.("Overheard catch-up not made", {
            batch_id: batch.id,
            post_count: batch.inputs.length,
            reason: caught.reason,
          });
        }
        return { modelCalled: false, left: [] };
      }
      const { outcome: line, deleted } =
        caught.summary === null
          ? { outcome: "nothing_to_keep" as const, deleted: [] }
          : await writeLine(deps.store, batch, caught.summary);
      let dropped = 0;
      const read = new Set(ids(caught.read));
      const deletedRead = deleted.filter((id) => read.has(id));
      if (line === "nothing_to_keep" || line === "written") {
        dropped = await deps.store.dropCaughtUp(batch, ids(caught.read));
      } else if (line === "skipped" && deletedRead.length > 0) {
        dropped = await deps.store.dropCaughtUp(batch, deletedRead);
      } else if (line === "channel_gone") {
        dropped = await deps.store.dropCaughtUp(batch, ids(caught.read), {
          unjudged: true,
        });
      }
      // null: the gate closed under the line, and nothing more is done.
      deps.logger?.info?.("Overheard catch-up", {
        batch_id: batch.id,
        read_count: caught.read.length,
        left_count: caught.left.length,
        kept_count: caught.read.length - dropped,
        dropped_count: dropped,
        deleted_count: deletedRead.length,
        summary: line,
      });
      if (line === "written") await fold(batch);
      return { modelCalled: false, left: ids(caught.left) };
    },
  };
}

/** The judged post a record that spoke answers; null when it spoke none. */
function spokenTarget(
  record: M1Record | null,
  posts: readonly M1Post[],
): M1Post | null {
  if (
    record === null ||
    record.verdict.decision !== "speak" ||
    record.target === null
  ) {
    return null;
  }
  return posts.find((post) => post.ts === record.target) ?? null;
}

/**
 * Whether a reply is answered though its judgment could not be read: in a
 * thread the agent was called in, as silence would lose it, unless it names
 * others alone. A held reply can name the agent too, by an edit. Any other
 * reply stays quiet, and one of work going on goes to its work.
 */
function answeredUnread(
  claimed: ClaimedReplyJudgment,
  { record, unread }: M1Judgment,
): boolean {
  const { grade, posts } = claimed.subject;
  const [post] = posts;
  return (
    record !== null &&
    unread === true &&
    claimed.held === true &&
    claimed.called === true &&
    (grade === "m1_engaged" || grade === "m1") &&
    post !== undefined &&
    !namesOnlyOthers(post.body, claimed.botUserIds)
  );
}

/**
 * Starts the answer a written judgment decided on, or finds there is none to
 * start. One that throws is left due, for `resumeAnswers` to go on with.
 */
async function startAnswer(
  deps: { store: Pick<M1JudgmentStore, "answerStarted">; logger?: VoidLogger },
  id: ConversationJudgmentId,
  start: () => Promise<void>,
) {
  try {
    await start();
    await deps.store.answerStarted(id);
  } catch (error) {
    deps.logger?.warn?.("An answer decided on did not start", {
      judgment_id: id,
      error,
    });
  }
}

/**
 * A reply that M1 read as telling the agent to go ahead with its thread's open
 * proposal. The replier starts it as their press of its [Start] would, and the
 * reply's text follows the draft in the task's first turn.
 */
export type M1ReplyStart = {
  judgmentId: ConversationJudgmentId;
  proposalId: TaskProposalId;
  workspaceId: string;
  agentId: string;
  teamId: string;
  channelId: string;
  /** The reply's thread: one the proposal is not of starts nothing. */
  topicId: ConversationTopicId;
  slackUserId: string;
  /** Its text as judged: the write let the held row go. */
  reply: { ts: string; body: string };
};

export interface M1ProposalStarter {
  start(reply: M1ReplyStart): Promise<TaskProposalStartResult>;
  /** Writes what came of it on the judgment's row, for its console. */
  recordStart(
    judgmentId: ConversationJudgmentId,
    result: TaskProposalStartResult,
  ): Promise<void>;
}

async function startProposal(
  deps: ReplyJudgmentDeps,
  claimed: ClaimedReplyJudgment,
  record: M1Record,
  target: M1Post,
) {
  const { subject } = claimed;
  if (
    deps.proposals === undefined ||
    record.proposalId === undefined ||
    claimed.held !== true ||
    claimed.replier === undefined ||
    subject.topicId === null
  ) {
    deps.logger.warn("Proposal start of a reply not made", {
      judgment_id: claimed.id,
    });
    return;
  }
  const result = await deps.proposals.start({
    judgmentId: claimed.id,
    proposalId: record.proposalId,
    workspaceId: subject.workspaceId,
    agentId: subject.agentId,
    teamId: subject.teamId,
    channelId: subject.channelId,
    topicId: subject.topicId,
    slackUserId: claimed.replier,
    reply: { ts: target.ts, body: target.body },
  });
  await deps.proposals.recordStart(claimed.id, result);
}

export type ReplyJudgmentRun = {
  judged: number;
  dropped: number;
  /** Results voided by a delete or an edit of the reply. */
  voided: number;
};

type ReplyJudgmentDeps = {
  store: Pick<
    M1JudgmentStore,
    | "finishReply"
    | "heldWorkClosed"
    | "keepUnread"
    | "answerStarted"
    | "waiting"
    | "waited"
  >;
  judge: Pick<M1Judge, "judge">;
  /**
   * Makes a turn of a reply that spoke and no session took: one in a thread the
   * agent took part in (`m1_engaged`), or one held in a thread of work done
   * (`m1`). A reply a session took is the session's to answer, and a reply of
   * work going on (`m1_to_task`) goes to its work, unless it only asks
   * (`btw`): a conversation turn answers that one, and the work never hears
   * it. One whose work closed while it waited is offered too, and the write
   * makes its turn only if the work is closed then.
   */
  speaker?: M1Speaker;
  /** Starts the open proposal of a reply read as `start`, in place of a turn. */
  proposals?: M1ProposalStarter;
  /** Unset: no reply is read as an answer to what the agent asked back. */
  questions?: OpenQuestions;
  logger: {
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  } & VoidLogger;
  onWait?: M1WaitBegun;
};

/** A claimed reply as judged, its record not written yet. */
type JudgedReply = {
  claimed: ClaimedReplyJudgment;
  record: M1Record | null;
  /** Its judgment could not be read, and it is one to answer all the same. */
  unread: boolean;
  /** Its judgment lost its wait. */
  lost: boolean;
  /** Its judgment waited the reply out. */
  waitedOut: boolean;
  askAgainAt?: Date;
  /** What the agent asked its writer that no judgment read it against. */
  notRead?: NonNullable<M1Judgment["notRead"]>;
};

async function judgeReply(
  deps: ReplyJudgmentDeps,
  claimed: ClaimedReplyJudgment,
  rejudge: boolean,
): Promise<JudgedReply> {
  const wait = waitOn(
    deps.store,
    { reply: claimed.id },
    claimed.freshTill,
    deps.onWait,
  );
  let judged: JudgedReply;
  const asked: { question?: "open" | NoOpenQuestion } = {};
  try {
    const judgment = await deps.judge.judge(claimed.subject, {
      rejudge,
      wait,
      ...(claimed.lastAttempt === undefined
        ? {}
        : { firstAttempt: claimed.lastAttempt + 1 }),
      questionTo: async () => {
        const found = await openQuestionTo(deps, claimed);
        if (found === null) return null;
        asked.question = typeof found === "string" ? found : "open";
        return typeof found === "string" ? null : found;
      },
    });
    if (asked.question !== undefined) {
      deps.logger.info?.("Reply judged by what the agent asked its writer", {
        judgment_id: claimed.id,
        question: asked.question,
        kind: judgment.saidKind ?? null,
      });
    }
    judged = {
      claimed,
      record: judgment.record,
      unread: answeredUnread(claimed, judgment),
      lost: wait.lost,
      waitedOut: judgment.waitedOut === true,
      ...(judgment.askAgainAt === undefined
        ? {}
        : { askAgainAt: judgment.askAgainAt }),
      ...(judgment.notRead === undefined ? {} : { notRead: judgment.notRead }),
    };
  } catch (error) {
    deps.logger.warn("Reply judgment failed", {
      judgment_id: claimed.id,
      error,
    });
    return {
      claimed,
      record: null,
      unread: false,
      lost: wait.lost,
      waitedOut: false,
    };
  }
  // Before the thread's others: however its claim ends, this one is judged.
  if (judged.unread && judged.record !== null) {
    await deps.store.keepUnread(
      claimed.id,
      judged.record,
      claimed.subject.posts[0]?.editMark ?? null,
    );
  }
  return judged;
}

/**
 * Writes a judged reply's record, counted in `run`, judging it once more when
 * its text changed since. `answers`: whether one whose judgment is unread is
 * the one to answer; it stays quiet when a later one's answer takes it.
 */
async function writeReply(
  deps: ReplyJudgmentDeps,
  first: JudgedReply,
  run: ReplyJudgmentRun,
  answers = true,
): Promise<JudgedReply & { written: boolean }> {
  const recorded = (judged: JudgedReply): JudgedReply => {
    const { record, unread, claimed } = judged;
    const [post] = claimed.subject.posts;
    if (!unread || !answers || record === null || post === undefined) {
      return judged;
    }
    return {
      ...judged,
      record: {
        ...record,
        verdict: { outcome: "failed", decision: "speak", reason: "malformed" },
        target: post.ts,
      },
    };
  };
  const optionsOf = ({
    claimed,
    record,
    unread,
    lost,
    waitedOut,
    askAgainAt,
  }: JudgedReply) => ({
    ...(claimed.claim === undefined ? {} : { claim: claimed.claim }),
    // Not an unread one's: the thread's next claim may hold the others by
    // then, and would answer them beside this one.
    ...(record !== null && !unread && !lost ? { letGo: true as const } : {}),
    ...(waitedOut
      ? {
          waitedOut:
            askAgainAt === undefined
              ? claimed.subject
              : { ...claimed.subject, askAgainAt },
        }
      : {}),
  });
  let judged = recorded(first);
  const { claimed } = first;
  const [post] = claimed.subject.posts;
  let written = await deps.store.finishReply(claimed.id, judged.record, {
    ...(post === undefined
      ? {}
      : { read: { body: post.body, editMark: post.editMark } }),
    ...(claimed.readAt === undefined ? {} : { readAt: claimed.readAt }),
    // One that lost its wait holds no place to be judged again with.
    ...(judged.lost ? { final: true } : {}),
    ...optionsOf(judged),
  });
  if (typeof written === "object" && judged.record !== null) {
    logVoided(deps.logger, judged.record, written.voided);
    if (written.rejudge !== null) {
      // Once more on the text it has now; voided again, it is not.
      const { readAt, ...read } = written.rejudge;
      const posts = claimed.subject.posts.map((each) => ({ ...each, ...read }));
      judged = recorded(
        await judgeReply(
          deps,
          { ...claimed, subject: { ...claimed.subject, posts } },
          true,
        ),
      );
      written = await deps.store.finishReply(claimed.id, judged.record, {
        read,
        readAt,
        final: true,
        ...optionsOf(judged),
      });
      if (typeof written === "object" && judged.record !== null) {
        logVoided(deps.logger, judged.record, written.voided);
      }
    }
  }
  if (written === "written") run.judged += 1;
  else if (written === "dropped") run.dropped += 1;
  else if (written !== "released") run.voided += 1;
  return { ...judged, written: written === "written" };
}

/**
 * What a written reply's verdict calls for: its unasked turn, its thread's
 * proposal started, its writer told that their answer was not read, or
 * nothing. `context`: the replies its answer takes along.
 */
async function answerReply(
  deps: ReplyJudgmentDeps,
  { claimed, record, notRead }: JudgedReply,
  context: M1Spoken["context"] = [],
): Promise<void> {
  if (notRead !== undefined) {
    try {
      await notRead.question.notRead(notRead.why);
    } catch (error) {
      deps.logger.warn("An answer not read was not told", {
        judgment_id: claimed.id,
        error: error instanceof Error ? error.name : "error",
      });
    }
    return;
  }
  const target = spokenTarget(record, claimed.subject.posts);
  if (record === null || target === null) return;
  const { subject } = claimed;
  const btw = subject.grade === "m1_to_task" && record.taskReplyKind === "btw";
  await startAnswer(deps, claimed.id, async () => {
    if (record.answers !== undefined) {
      // Its writer called the agent with it: their turn, not the agent's own.
      await record.answers.answered();
    } else if (record.taskReplyKind === "start") {
      // Its thread's proposal is started, or not: no conversation turn.
      await startProposal(deps, claimed, record, target);
    } else if (
      deps.speaker !== undefined &&
      (subject.grade === "m1_engaged" ||
        (subject.grade === "m1" && claimed.held === true) ||
        (subject.grade === "m1_to_task" &&
          claimed.held === true &&
          (btw || (await deps.store.heldWorkClosed(claimed.id))))) &&
      subject.topicId !== null
    ) {
      await deps.speaker.speak({
        judgmentId: claimed.id,
        grade: subject.grade,
        workspaceId: subject.workspaceId,
        agentId: subject.agentId,
        conversationId: subject.conversationId,
        teamId: subject.teamId,
        channelId: subject.channelId,
        target: {
          inputId: target.inputId,
          topicId: subject.topicId,
          ts: target.ts,
          body: target.body,
        },
        context,
        ...(btw ? { btw: true as const } : {}),
      });
    }
  });
}

/** What a claim must have left for its unread replies to be answered under it. */
const ANSWER_UNREAD_MS = 30_000;

/**
 * Judges a thread's claimed replies in order, past any deadline but the
 * claim's own end: those left then, or when a judgment lost its wait or waited
 * its reply out, are a later claim's. What was judged stays judged: a verdict
 * is written as it comes, and one that could not be read is kept
 * (`keepUnread`) till all are judged, when the last is answered.
 */
async function judgeThread(
  deps: ReplyJudgmentDeps & { clock: () => number },
  thread: readonly ClaimedReplyJudgment[],
  run: ReplyJudgmentRun,
): Promise<void> {
  const claimEnds = Math.max(...thread.map((each) => each.freshTill.getTime()));
  const unread: JudgedReply[] = [];
  let judgedOne = false;
  let left = false;
  for (const claimed of thread) {
    if (claimed.unread !== undefined) {
      unread.push({
        claimed,
        record: claimed.unread,
        unread: true,
        lost: false,
        waitedOut: false,
      });
      continue;
    }
    // A reply of work going on is given up with its claim, not claimed again.
    if (
      judgedOne &&
      claimed.subject.grade !== "m1_to_task" &&
      deps.clock() >= claimEnds
    ) {
      left = true;
      continue;
    }
    const judged = await judgeReply(deps, claimed, false);
    judgedOne = true;
    if (judged.unread) {
      unread.push(judged);
      continue;
    }
    const done = await writeReply(deps, judged, run);
    if (done.written) await answerReply(deps, done);
    if (done.lost || done.waitedOut) return;
  }
  // Judging took most of the claim: the next one has only to answer.
  if (left || (judgedOne && deps.clock() > claimEnds - ANSWER_UNREAD_MS)) {
    return;
  }
  await answerUnread(deps, unread, run);
}

/**
 * Of a thread's replies whose judgment could not be read, answers the last
 * alone, the earlier ones its context: as they were posted, which is not always
 * as they came. Written from the last back, so when that one turns out deleted,
 * or read once edited, the one before it is last.
 */
async function answerUnread(
  deps: ReplyJudgmentDeps,
  replies: readonly JudgedReply[],
  run: ReplyJudgmentRun,
): Promise<void> {
  const postedAt = ({ claimed }: JudgedReply) =>
    Number(claimed.subject.posts[0]?.ts);
  const unread = [...replies].sort((a, b) => postedAt(a) - postedAt(b));
  let last: JudgedReply | undefined;
  const context: M1Spoken["context"] = [];
  try {
    for (const judged of unread.reverse()) {
      const done = await writeReply(deps, judged, run, last === undefined);
      if (done.written && !done.unread) await answerReply(deps, done);
      else if (done.written && last === undefined) last = done;
      else if (done.written) {
        context.unshift(
          ...done.claimed.subject.posts.map(({ ts, body }) => ({ ts, body })),
        );
      }
      if (done.lost || done.waitedOut) break;
    }
  } finally {
    // Its record says it spoke, whatever failed after it.
    if (last !== undefined) await answerReply(deps, last, context);
  }
}

/** Judges waiting replies, a thread at a time, until none waits or `deadline` passes. */
export async function runReplyJudgments(
  deps: ReplyJudgmentDeps & {
    store: Pick<M1JudgmentStore, "claimReplies">;
    deadline: number;
    clock?: () => number;
  },
): Promise<ReplyJudgmentRun> {
  const clock = deps.clock ?? Date.now;
  const run: ReplyJudgmentRun = { judged: 0, dropped: 0, voided: 0 };
  while (clock() < deps.deadline) {
    const thread = await deps.store.claimReplies();
    if (thread.length === 0) break;
    await judgeThread({ ...deps, clock }, thread, run);
  }
  return run;
}

/** How often a replica looks for batches and replies to judge. */
export const M1_POLL_INTERVAL_MS = 5_000;
/** How long one look may go on judging. */
export const M1_RUN_BUDGET_MS = 30_000;
/**
 * Judges what is due on every replica. A pass looks with one place, and each
 * that takes work opens the next, up to as many as the
 * egress proxy runs provider exchanges at once for one client
 * (`EGRESS_EXCHANGES_AT_ONCE`): a judgment waits in the proxy's line and the
 * provider's, and in no count of conversation turns. Each
 * time a place frees, a thread's waiting replies go before the buffer's
 * batches, so batches that fill the pass do not starve a reply; but while a
 * batch waits, threads take one place fewer, so replies do not starve it
 * either. A channel
 * being judged is not taken again until its judgment ends: its M1 call has
 * one place. One place with nothing to take looks again while another still
 * judges, so a reply that comes meanwhile does not wait for the next pass.
 * Each batch and each reply is taken by one replica alone.
 *
 * A judgment that begins a wait, on the provider's limit or its line, leaves
 * its pass for the runner's waiting line: its place takes other work, and
 * the pass ends without it, so the next one is not put off. When its wait is
 * over it judges out of any pass. Its channel is not taken again meanwhile,
 * and it is counted in the pass it ends in or before.
 */
export function createM1JudgmentRunner(deps: {
  batches: JudgmentBatchStore;
  store: M1JudgmentStore;
  judge: M1Judge;
  folder?: Pick<SummaryFolder, "fold">;
  /** Unset: judgments are recorded and nothing more. */
  speaker?: M1Speaker;
  proposals?: M1ProposalStarter;
  questions?: OpenQuestions;
  logger: {
    info(message: string, fields?: Readonly<Record<string, unknown>>): void;
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
  /** The bytes of overheard text the buffer may hold (JUDGMENT_BUFFER_DISK_MB). */
  diskBytes?: number;
  /**
   * Tells of a reply waiting and of a turn's end, which lets its thread's
   * replies be judged. A notice may be missed: the interval stays.
   */
  wakeup?: Pick<ConversationTurnWakeup, "wait"> | undefined;
  clock?: () => number;
  recheckMs?: number;
}) {
  const clock = deps.clock ?? Date.now;
  const noBatches = (): JudgmentBatchRun => ({
    judged: 0,
    caughtUp: 0,
    failed: 0,
  });
  const recheckMs = deps.recheckMs ?? M1_RECHECK_MS;
  // By batch or reply: takes the work whose judgment began a wait out of its pass.
  const leaves = new Map<string, () => void>();
  const onWait: M1WaitBegun = (on) =>
    leaves.get("batch" in on ? on.batch : on.reply)?.();
  const batchJudge = createM1BatchJudge({ ...deps, onWait });
  const replyDeps: Parameters<typeof judgeThread>[0] = {
    store: deps.store,
    clock,
    judge: deps.judge,
    ...(deps.speaker === undefined ? {} : { speaker: deps.speaker }),
    ...(deps.proposals === undefined ? {} : { proposals: deps.proposals }),
    ...(deps.questions === undefined ? {} : { questions: deps.questions }),
    logger: deps.logger,
    onWait,
  };
  const batchDeps = {
    store: deps.batches,
    judge: batchJudge,
    logger: deps.logger,
  };
  // The waiting line, over passes: the judgments out of their pass, and
  // their channels.
  const waiting = new Set<Promise<void>>();
  const waitingChannels: JudgmentBatchChannel[] = [];
  // What ended since the last pass did.
  const batches = noBatches();
  const replies: ReplyJudgmentRun = { judged: 0, dropped: 0, voided: 0 };
  // The one place with nothing to take, till its next look.
  let idle: AbortController | undefined;
  // A notice came while no place was idle: a look under way may have missed
  // what it tells of.
  let told = false;
  /** Has the idle place look now, or the next to be idle look once more. */
  const lookAgain = () => {
    told = true;
    idle?.abort();
  };
  async function runOnce(stopped: () => boolean = () => false) {
    try {
      const resumed = await deps.store.resumeAnswers();
      if (Object.keys(resumed).length > 0) {
        deps.logger.info("Answers that had not started", { ...resumed });
      }
    } catch (error) {
      deps.logger.warn("Answers that had not started were not gone on with", {
        error,
      });
    }
    const places = EGRESS_EXCHANGES_AT_ONCE;
    const deadline = clock() + M1_RUN_BUDGET_MS;
    // A stop ends the pass after the judgments in hand.
    const going = () => !stopped() && clock() < deadline;
    const deferred: JudgmentBatchChannel[] = [];
    const busy: JudgmentBatchChannel[] = [];
    let threads = 0;
    type Work =
      | { thread: ClaimedReplyJudgment[]; channel: JudgmentBatchChannel }
      | { closed: ClosedJudgmentBatch; channel: JudgmentBatchChannel };
    const takeThread = async (): Promise<Work | null> => {
      const thread = await deps.store.claimReplies({
        skip: [...busy, ...waitingChannels],
      });
      const [head] = thread;
      if (head === undefined) return null;
      const channel = batchChannelOf(head.subject);
      busy.push(channel);
      threads += 1;
      return { thread, channel };
    };
    const takeBatch = async (): Promise<Work | null> => {
      const closed = await deps.batches.closeNext({
        skip: [...busy, ...waitingChannels, ...deferred],
        ...(deps.diskBytes === undefined ? {} : { diskBytes: deps.diskBytes }),
      });
      if (closed === null) return null;
      const channel = batchChannelOf(closed.batch);
      busy.push(channel);
      return { closed, channel };
    };
    // One pick at a time, so two places never take one channel.
    let picking: Promise<unknown> = Promise.resolve();
    const pick = () => {
      const next = picking.then(async (): Promise<Work | null> => {
        if (!going()) return null;
        // Threads never hold the last place while a batch waits: replies
        // coming faster than they are judged would keep a batch out until its
        // buffer's time ran out. A pass of one place takes threads first.
        if (places > 1 && threads >= places - 1) {
          return (await takeBatch()) ?? (await takeThread());
        }
        return (await takeThread()) ?? (await takeBatch());
      });
      picking = next.catch(() => {});
      return next;
    };
    /** Judges the work in a place, till it has ended or left the pass. */
    const judging = (work: Work) =>
      new Promise<void>((free, fail) => {
        const ids =
          "thread" in work
            ? work.thread.map((claimed) => claimed.id)
            : [work.closed.batch.id];
        // Where its channel is kept from another take.
        let held = busy;
        const judged = async () => {
          try {
            if ("thread" in work) {
              await judgeThread(replyDeps, work.thread, replies);
            } else {
              await judgeClosedBatch(batchDeps, work.closed, batches, deferred);
            }
          } finally {
            for (const id of ids) leaves.delete(id);
            if ("thread" in work && held === busy) threads -= 1;
            held.splice(held.indexOf(work.channel), 1);
          }
        };
        let end: Promise<void> | undefined;
        const leave = () => {
          if (held !== busy || end === undefined) return;
          busy.splice(busy.indexOf(work.channel), 1);
          if ("thread" in work) threads -= 1;
          held = waitingChannels;
          held.push(work.channel);
          const line: Promise<void> = end
            .catch((error) =>
              deps.logger.warn("M1 judgment failed after its wait", {
                error,
              }),
            )
            .finally(() => waiting.delete(line));
          waiting.add(line);
          free();
        };
        for (const id of ids) leaves.set(id, leave);
        end = judged();
        end.then(free, fail);
      });
    const open = new Set<Promise<void>>();
    const failures: unknown[] = [];
    const place = async () => {
      for (;;) {
        const work = await pick().catch((error: unknown) => {
          failures.push(error);
          return null;
        });
        if (work !== null) {
          // Where one was due another may be, and one notice may stand for
          // more than one reply.
          if (idle !== undefined) lookAgain();
          else if (open.size < places) openPlace();
          await judging(work).catch((error: unknown) => failures.push(error));
          continue;
        }
        if (busy.length === 0 || !going() || idle !== undefined) return;
        if (!told) {
          idle = new AbortController();
          await delayOrAbort(recheckMs, idle.signal);
          idle = undefined;
        }
        told = false;
      }
    };
    const openPlace = () => {
      const opened: Promise<void> = place().finally(() => open.delete(opened));
      open.add(opened);
    };
    told = false;
    openPlace();
    while (open.size > 0) await Promise.all(open);
    if (failures.length > 0) throw failures[0];
    const run = { batches: { ...batches }, replies: { ...replies } };
    Object.assign(batches, noBatches());
    Object.assign(replies, { judged: 0, dropped: 0, voided: 0 });
    if (
      run.batches.judged +
        run.batches.caughtUp +
        run.batches.failed +
        run.replies.judged +
        run.replies.voided >
      0
    ) {
      deps.logger.info("M1 judgment pass", {
        ...run.batches,
        replies: run.replies,
      });
    }
    return run;
  }
  function start(intervalMs = M1_POLL_INTERVAL_MS) {
    const polling = startPolling(intervalMs, runOnce, (error) =>
      deps.logger.warn("M1 judgment pass failed", {
        error,
      }),
    );
    const stopping = new AbortController();
    void (async () => {
      while (deps.wakeup !== undefined && !stopping.signal.aborted) {
        await deps.wakeup.wait(stopping.signal);
        lookAgain();
        polling.wake();
      }
    })();
    return {
      /** Ends after the judgments in hand, those in the waiting line too. */
      async stop() {
        stopping.abort();
        await polling.stop();
        await Promise.all(waiting);
      },
    };
  }
  return { runOnce, start };
}
