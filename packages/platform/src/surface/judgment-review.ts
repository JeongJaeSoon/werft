import {
  type ConversationJudgmentId,
  type GetSlackJudgmentsQuery,
  type GetSlackJudgmentsResponse,
  type JudgmentAnswer,
  type JudgmentGrade,
  type JudgmentOutcome,
  type JudgmentReason,
  type M1Decision,
  SLACK_JUDGMENT_RECENT_LIMIT,
  SLACK_JUDGMENT_WINDOW_DAYS,
  type SlackJudgmentChannel,
  slackMessageUrl,
  TASK_PROPOSAL_OPEN_FOR_MS,
  TASK_PROPOSAL_OUTCOME_VALUES,
  type TaskClosedReason,
  type TaskProposalState,
  type TaskProposalView,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
  requirePermitted,
} from "../access-control/index.ts";
import type { ConversationViewer } from "../access-control/ports/conversation-access.ts";
import {
  type StoredTaskProposal,
  taskProposalResult,
  taskProposalView,
} from "../conversations/index.ts";

/** One channel's judged records of the window, a row per reason and decision. */
export type JudgmentTallyRow = {
  teamId: string;
  channelId: string;
  /** Null when no binding of the channel knows it. */
  channelKind: "public_channel" | "private_channel" | "dm" | null;
  m1JudgmentsPerHour: number | null;
  reason: JudgmentReason;
  decision: M1Decision;
  count: number;
};

export type JudgmentReviewItem = {
  id: ConversationJudgmentId;
  grade: JudgmentGrade;
  teamId: string;
  channelId: string;
  ts: string;
  outcome: JudgmentOutcome;
  decision: M1Decision;
  reason: JudgmentReason;
  /** Null when no unasked turn was made of it. */
  answer: JudgmentAnswer | null;
  /** Left quiet, and the reply to a later message of its thread took it along. */
  answeredWithLater: boolean;
  /** Null unless its turn decided `propose_task`. */
  proposal: StoredTaskProposal | null;
  judgedAt: Date;
};

/** One count of the window's proposals, by state and its task's close. */
export type TaskProposalTallyRow = {
  state: TaskProposalState;
  taskClosedReason: TaskClosedReason | null;
  unanswered: boolean;
  count: number;
};

/**
 * One channel's overheard posts removed unread: as its listening stopped, and
 * with no judgment (the disk, a deleted channel).
 */
export type DroppedTallyRow = Pick<
  JudgmentTallyRow,
  "teamId" | "channelId" | "channelKind" | "m1JudgmentsPerHour"
> & { unlistened: number; unjudged: number };

/**
 * The window's judgments against a person's later mention of the agent in the
 * thread their message starts: `speak` the ones that spoke and made no turn.
 */
export type ShadowSpeechTally = {
  speak: number;
  speakCalled: number;
  quietCalled: number;
};

/** Whose judgments, and of them the ones in conversations `viewer` may see. */
export type JudgmentsSeen = {
  workspaceId: string;
  agentId: string;
  viewer: ConversationViewer;
};

/** M1's judgment records as an agent's admins read them; codes only. */
export interface JudgmentReviewStore {
  /** The database's clock. */
  now(): Promise<Date>;
  /** The agent's channels with any, since counting began; no window. */
  droppedTallies(input: JudgmentsSeen): Promise<DroppedTallyRow[]>;
  tallies(input: JudgmentsSeen & { since: Date }): Promise<JudgmentTallyRow[]>;
  /** Newest first. */
  recent(
    input: JudgmentsSeen & {
      since: Date;
      /** Only the records with this reason. */
      reason?: JudgmentReason;
      /** Only the records with this answer. */
      answer?: JudgmentAnswer;
      limit: number;
    },
  ): Promise<JudgmentReviewItem[]>;
  /** The proposals made of the window's judged records. */
  proposalTallies(
    input: JudgmentsSeen & { since: Date },
  ): Promise<TaskProposalTallyRow[]>;
  /**
   * The judgments of `since` to `settledBefore`, each against a mention up to
   * `calledWithinMs` after it.
   */
  shadowSpeech(
    input: JudgmentsSeen & {
      since: Date;
      settledBefore: Date;
      calledWithinMs: number;
    },
  ): Promise<ShadowSpeechTally>;
}

type TaskProposalResult = NonNullable<TaskProposalView["result"]>;

function proposalSummary(rows: readonly TaskProposalTallyRow[]) {
  let count = 0;
  const byResult = new Map<TaskProposalResult, number>();
  for (const row of rows) {
    count += row.count;
    const result = taskProposalResult(row);
    if (result !== null) {
      byResult.set(result, (byResult.get(result) ?? 0) + row.count);
    }
  }
  const order = (result: TaskProposalResult) =>
    TASK_PROPOSAL_OUTCOME_VALUES.indexOf(result);
  return {
    count,
    results: [...byResult]
      .map(([result, n]) => ({ result, count: n }))
      .sort((a, b) => b.count - a.count || order(a.result) - order(b.result)),
  };
}

const DAY_MS = 86_400_000;
const channelKey = (teamId: string, channelId: string) =>
  `${teamId}:${channelId}`;

/**
 * Who sees M1's shadow records: owners, admins and the agent's admins, those
 * of the conversations they may view. The rest are in no row and no count.
 * Codes and links only; no message text is stored here to show.
 */
export function createJudgmentReviewService(deps: {
  authorization: AuthorizationPolicy;
  store: JudgmentReviewStore;
}) {
  const { authorization, store } = deps;
  return {
    async getSlackJudgments(
      caller: Caller,
      agentId: string,
      query: GetSlackJudgmentsQuery = {},
    ): Promise<GetSlackJudgmentsResponse> {
      await requirePermitted(authorization, caller, "judgment.read", {
        kind: "agent",
        id: agentId,
      });
      const seen = {
        workspaceId: caller.ownerId,
        agentId,
        viewer: await conversationViewerFor(authorization, caller, [agentId]),
      };
      const now = (await store.now()).getTime();
      const since = new Date(now - SLACK_JUDGMENT_WINDOW_DAYS * DAY_MS);
      // A person has one fixed day, the contracts' constant, to call the
      // agent; an install's own proposal setting does not move it.
      const settledBefore = new Date(now - TASK_PROPOSAL_OPEN_FOR_MS);
      const [rows, proposalRows, dropped, speech, recent] = await Promise.all([
        store.tallies({ ...seen, since }),
        store.proposalTallies({ ...seen, since }),
        store.droppedTallies(seen),
        store.shadowSpeech({
          ...seen,
          since,
          settledBefore,
          calledWithinMs: TASK_PROPOSAL_OPEN_FOR_MS,
        }),
        store.recent({
          ...seen,
          since,
          ...(query.reason === undefined ? {} : { reason: query.reason }),
          ...(query.answer === undefined ? {} : { answer: query.answer }),
          limit: SLACK_JUDGMENT_RECENT_LIMIT,
        }),
      ]);
      const byChannel = new Map<string, SlackJudgmentChannel>();
      const channelOf = (
        row: Omit<DroppedTallyRow, "unlistened" | "unjudged">,
      ) => {
        const key = channelKey(row.teamId, row.channelId);
        let channel = byChannel.get(key);
        if (channel === undefined) {
          channel = {
            slack_team_id: row.teamId,
            channel_id: row.channelId,
            channel_kind:
              row.channelKind === "public_channel" ||
              row.channelKind === "private_channel"
                ? row.channelKind
                : null,
            m1_judgments_per_hour: row.m1JudgmentsPerHour,
            judgments: 0,
            speak: 0,
            reasons: [],
            unlistened_dropped: 0,
            unjudged_dropped: 0,
          };
          byChannel.set(key, channel);
        }
        return channel;
      };
      for (const row of rows) {
        const channel = channelOf(row);
        channel.judgments += row.count;
        if (row.decision === "speak") channel.speak += row.count;
        const reason = channel.reasons.find((r) => r.reason === row.reason);
        if (reason) reason.count += row.count;
        else channel.reasons.push({ reason: row.reason, count: row.count });
      }
      // A channel with posts removed so shows them, judged in the window or not.
      for (const row of dropped) {
        const channel = channelOf(row);
        channel.unlistened_dropped += row.unlistened;
        channel.unjudged_dropped += row.unjudged;
      }
      const visible = [...byChannel.values()];
      for (const channel of visible) {
        channel.reasons.sort(
          (a, b) => b.count - a.count || a.reason.localeCompare(b.reason),
        );
      }
      visible.sort(
        (a, b) =>
          b.judgments - a.judgments || a.channel_id.localeCompare(b.channel_id),
      );
      return {
        window_days: SLACK_JUDGMENT_WINDOW_DAYS,
        since: since.toISOString(),
        channels: visible,
        recent: recent.map((item) => ({
          id: item.id,
          grade: item.grade,
          slack_team_id: item.teamId,
          channel_id: item.channelId,
          ts: item.ts,
          url: slackMessageUrl(item.channelId, item.ts),
          outcome: item.outcome,
          decision: item.decision,
          reason: item.reason,
          answer: item.answer,
          answered_with_later: item.answeredWithLater,
          proposal: item.proposal && taskProposalView(item.proposal),
          judged_at: item.judgedAt.toISOString(),
        })),
        proposals: proposalSummary(proposalRows),
        shadow_speech: {
          settled_before: settledBefore.toISOString(),
          speak: speech.speak,
          speak_called: speech.speakCalled,
          quiet_called: speech.quietCalled,
        },
      };
    },
  };
}

export type JudgmentReviewService = ReturnType<
  typeof createJudgmentReviewService
>;
