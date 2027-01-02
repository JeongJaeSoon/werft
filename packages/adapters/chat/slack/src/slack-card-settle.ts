import {
  DEFAULT_USER_LOCALE,
  reminderHeldText,
  slackLineLink,
  slackMessageUrl,
  waitNoticeSaid,
} from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardRendered,
  SurfaceCardSettleStore,
  SurfaceToldPlace,
} from "@werft-ai/platform";
import {
  APPROVAL_WAIT_DEDUPE_PREFIX,
  SURFACE_CARD_SETTLE_WINDOW_MS,
} from "@werft-ai/platform";
import { checkedAside } from "@werft-ai/system";
import { publicChannelsOf } from "./channel-read-audience.ts";
import { slackPostAgain, slackReplyInstead } from "./outbox-delivery.ts";
import {
  slackAiLabelSuffix,
  slackWerftCardLabel,
  withSlackAiLabel,
} from "./slack-ai-label.ts";
import {
  type SlackIntroductionItem,
  slackChannelIntroductionMessage,
} from "./slack-channel-introduction.ts";
import type { CodeChannelJudged } from "./slack-code-channel-gate.ts";
import {
  SlackApiError,
  type SlackBotApi,
  type SlackDirectMessageApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { readsEveryWord, slackNoticeNow } from "./slack-notice-over.ts";
import { slackOutboxFoot } from "./slack-outbox-foot.ts";
import { sessionUrl, slackOutboxGuard } from "./slack-outbox-render.ts";
import { slackPersonNotice, withNoticeOrigin } from "./slack-person-notice.ts";
import type { SlackPostFootReader } from "./slack-post-foot.ts";
import { withPromptExpiry } from "./slack-prompt-expiry.ts";
import {
  escapeMrkdwn,
  guardSlackCardBlocks,
  slackDoneCard,
  slackGuardedCardText,
  slackPausedCard,
  slackSettledCard,
} from "./slack-prompts.ts";
import { slackRoutineCardBlocks } from "./slack-routine-card.ts";
import {
  slackEndedRoutineProposalMessage,
  slackExpiredRoutineProposalMessage,
  slackOverRoutineProposalLine,
  slackRoutineDraftOf,
  slackStartedRoutineProposalMessage,
} from "./slack-routine-proposal.ts";
import { slackMaskedBody } from "./slack-secret-mask.ts";
import { slackSettledResult } from "./slack-settled-result.ts";
import {
  slackExpiredTaskProposalMessage,
  slackStartedTaskProposalMessage,
} from "./slack-task-proposal.ts";
import { slackWaitArmedBlocks } from "./slack-wait-notice.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

/** The cards that are the agent's own words; the others are Werft's. */
const AGENT_CARD =
  /^(?:task_proposal|look_around_proposal|channel_introduction):/;

/** Lease 60s, takeover grace 30s, window 5 min. */
export const SLACK_CARD_SETTLE_TIMING = {
  leaseMs: 60_000,
  graceMs: 30_000,
  windowMs: SURFACE_CARD_SETTLE_WINDOW_MS,
  /** Above the 10s HTTP deadline (SLACK_HTTP_TIMEOUT_MS) with room to spare. */
  minLeaseLeftMs: 15_000,
  batchSize: 20,
  retryMs: 30_000,
  /** Between looks for a reader who is out of the work's private channel. */
  readerBackMs: 60 * 60_000,
  /** From when it was posted, how long a message is looked at for them. */
  readerAwaitedMs: 30 * 24 * 60 * 60_000,
  backoffMs: [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000],
  /** Failures, rate limits not counted, before a card is given up. */
  maxAttempts: 5,
} as const;

/** Answers after which Slack takes no edit of the message. */
const CARD_GONE = new Set([
  "message_not_found",
  "cant_update_message",
  "channel_not_found",
  "is_archived",
  "not_in_channel",
]);
const CARD_BAD_BLOCKS = new Set(["invalid_blocks", "msg_blocks_too_long"]);
/** A row to a person's account rather than a channel: the app's DM with them. */
const DIRECT = /^[UW]/;

type DrawnCard = {
  rendered: SurfaceCardRendered;
  text: string;
  blocks: unknown[];
  /** What Werft's line says of it, as escaped mrkdwn. */
  foot?: string | undefined;
  /** The text and blocks have their line already. */
  whole?: true;
  /** The post is taken down. */
  removed?: true;
};

/**
 * What the card should show from its request as stored. Null when the
 * request is gone from the owner's sessions; "keep" for a card left as
 * Slack shows it.
 */
async function drawChoice(
  store: SurfaceCardSettleStore,
  row: SurfaceCardClaim,
  consoleOrigin: string | null,
  publicOnly: (channelIds: readonly string[]) => Promise<string[]>,
): Promise<DrawnCard | "keep" | null> {
  const body = await checkedAside(() => slackMaskedBody(row.body));
  const claim = { ...row, body };
  // Redrawn in the scope the card was first drawn in.
  const { guard } = slackOutboxGuard({
    kind: "input_notice",
    channelId: claim.channelId,
    conversationScope: claim.conversationScope ?? null,
  });
  const open = {
    rendered: "open" as const,
    text: claim.body.text,
    blocks: guardSlackCardBlocks(claim.body.blocks ?? [], guard),
  };
  const [prefix] = claim.dedupeKey.split(":");
  // A proposal's post loses its [Start] once the proposal expired, or once
  // its task's session opened; a started one whose session did not open
  // keeps it for its starter's next press. Any other state is drawn as it
  // was posted. A look-around proposal's card is drawn the same.
  if (prefix === "task_proposal" || prefix === "look_around_proposal") {
    const proposal = await store.proposal(claim);
    const foot = slackOutboxFoot(claim.body, guard);
    const drawn = async () => ({
      locale: claim.body.locale ?? DEFAULT_USER_LOCALE,
      text: claim.body.text,
      lookedAt:
        claim.body.looked_at && (await publicOnly(claim.body.looked_at)),
    });
    if (proposal?.state === "expired") {
      return {
        rendered: "expired",
        foot,
        ...slackExpiredTaskProposalMessage(await drawn()),
      };
    }
    if (proposal?.state === "started" && proposal.sessionId !== null) {
      return {
        rendered: "started",
        foot,
        ...slackStartedTaskProposalMessage({
          ...(await drawn()),
          starterSlackUserId: proposal.starterSlackUserId,
          threadUrl:
            proposal.startPostTs === undefined
              ? null
              : slackMessageUrl(claim.channelId, proposal.startPostTs),
          linkUrl: sessionUrl(consoleOrigin, proposal.sessionId) ?? null,
        }),
      };
    }
    return "keep";
  }
  // A call to a request goes once the request waits no more: its card says how
  // it was settled. A direct message stays, as its notification was read.
  if (claim.body.called) {
    if (await store.turnWaits(claim)) return "keep";
    if (!DIRECT.test(claim.channelId)) {
      return { rendered: "done", text: "", blocks: [], removed: true };
    }
    const { person_notice: notice, locale } = claim.body;
    // One an earlier release sent names no agent.
    const agent =
      notice?.said.kind === "approval_waiting"
        ? notice.said.facts.agent
        : { agent: "", name: null };
    return {
      rendered: "done",
      ...slackPersonNotice(
        { kind: "approval_waiting", facts: { state: "over", agent } },
        {
          locale: locale ?? DEFAULT_USER_LOCALE,
          workspaceName: notice?.workspace ?? null,
          accounts: {},
          consoleOrigin,
          as: claim.body.approver_as,
          guard,
        },
      ),
    };
  }
  // A wait's line goes once the wait is over: the agent's answer follows, or
  // a line of its own says why none does.
  if (claim.body.wait_id !== undefined) {
    const wait = await store.wait(claim);
    if (wait === null) return null;
    const locale = claim.body.locale ?? DEFAULT_USER_LOCALE;
    if (wait.endReason === null) {
      // As it was posted, unless a stop holds the wait: it says so until the
      // wait goes on, over its [Turn off] all the while.
      const edited =
        claim.rendered === "waitStopped" ||
        claim.rendered === "waitPaused" ||
        claim.rendered === "waitForWords" ||
        claim.uncertain ||
        claim.inherited;
      const [rendered, text] = wait.stopped
        ? ([
            "waitStopped",
            waitNoticeSaid(locale, wait, {
              is: "held",
              reason: "emergency_stopped",
            }).text,
          ] as const)
        : wait.paused && wait.dueAt !== undefined
          ? ([
              "waitPaused",
              reminderHeldText(locale, wait.dueAt, "held_by_pause"),
            ] as const)
          : wait.heldForWords && wait.dueAt !== undefined
            ? ([
                "waitForWords",
                reminderHeldText(
                  locale,
                  wait.dueAt,
                  readsEveryWord(claim) ? "held_for_words" : "held_for_mention",
                ),
              ] as const)
            : (["open", claim.body.text] as const);
      if (rendered === "open" && !edited) return "keep";
      return {
        rendered,
        text,
        blocks: slackWaitArmedBlocks({
          locale,
          waitId: claim.body.wait_id,
          said:
            slackWerftSaid(
              rendered === "open" ? "wait.armed" : "wait.held",
              text,
            ) ?? [],
        }),
      };
    }
    return { rendered: "done", text: "", blocks: [], removed: true };
  }
  // A routine draft's card loses its [Start] once its proposal expired or
  // was turned on; drawn again from the draft it went out with.
  const routine = claim.body.routine_proposal;
  if (prefix === "routine_proposal" && routine !== undefined) {
    const proposal = await store.proposal(claim);
    const line = slackOverRoutineProposalLine(claim.body);
    if (line !== null) {
      const over =
        proposal?.state === "expired" || proposal?.state === "started"
          ? proposal.state
          : proposal?.agentDeleted
            ? "ended"
            : null;
      return over === null ? "keep" : { rendered: over, ...line };
    }
    const card = {
      locale: claim.body.locale ?? DEFAULT_USER_LOCALE,
      text: claim.body.text,
      draft: slackRoutineDraftOf(routine),
    };
    if (proposal?.state === "expired") {
      return {
        rendered: "expired",
        ...slackExpiredRoutineProposalMessage(card),
      };
    }
    if (proposal?.agentDeleted) {
      return { rendered: "ended", ...slackEndedRoutineProposalMessage(card) };
    }
    if (proposal?.state === "started") {
      return {
        rendered: "started",
        ...slackStartedRoutineProposalMessage({
          ...card,
          starterSlackUserId: proposal.starterSlackUserId,
        }),
      };
    }
    return "keep";
  }
  // Its row is written again with whatever changes the card.
  const shown = claim.body.routine_card;
  if (shown !== undefined) {
    const locale = claim.body.locale ?? DEFAULT_USER_LOCALE;
    if (claim.detached) {
      return { rendered: "done", ...slackDoneCard(locale, null) };
    }
    return {
      rendered: `card:${shown.version}:${shown.done ? "done" : "open"}`,
      text: escapeMrkdwn(claim.body.text),
      blocks: slackRoutineCardBlocks(shown, locale),
    };
  }
  // An introduction's post is one card of up to three tasks, each drawn as
  // its own proposal stands, so it is redrawn whole whenever one moves: the
  // rendered mark names every task's state, and a post whose tasks are all
  // open is left as it was posted.
  if (prefix === "channel_introduction") {
    const offered = claim.body.proposals ?? [];
    const states = new Map(
      (await store.introduction(claim)).map((item) => [item.proposalId, item]),
    );
    const items = offered.map(
      ({ proposal_id, title, goal }): SlackIntroductionItem => {
        const item = states.get(proposal_id);
        const base = { proposalId: proposal_id, title, goal };
        if (item?.state === "expired") return { ...base, state: "expired" };
        if (item?.state === "started" && item.sessionId !== null) {
          return {
            ...base,
            state: "started",
            starterSlackUserId: item.starterSlackUserId,
            linkUrl: sessionUrl(consoleOrigin, item.sessionId) ?? null,
          };
        }
        return { ...base, state: "open" };
      },
    );
    if (items.every((item) => item.state === "open")) return "keep";
    return {
      rendered: `items:${items.map((item) => item.state).join(",")}`,
      ...slackChannelIntroductionMessage({
        locale: claim.body.locale ?? DEFAULT_USER_LOCALE,
        text: claim.body.text,
        items,
        ...(claim.body.notice === undefined
          ? {}
          : { notice: claim.body.notice }),
        publish: claim.body.publish,
      }),
    };
  }
  if (claim.kind !== "input_notice" && claim.body.tells !== undefined) {
    const standing = await store.standing(claim);
    const { tells } = claim.body;
    const body = withNoticeOrigin(row.body, consoleOrigin);
    // As it was sent: a last line that leads to its session still does.
    const link =
      claim.sessionId !== null && slackLineLink(tells) !== null
        ? sessionUrl(consoleOrigin, claim.sessionId)
        : undefined;
    const again = {
      ...row,
      body: { ...(link !== undefined && { link_url: link }), ...body },
    };
    return slackNoticeNow(again, tells, standing);
  }
  if (claim.detached || prefix !== "prompt") {
    if (await store.turnWaits(claim)) return open;
    if ((await store.standing(claim)).forNow) {
      return {
        rendered: "now:held",
        ...slackPausedCard(
          claim.body.locale ?? DEFAULT_USER_LOCALE,
          claim.body.link_url ?? null,
        ),
      };
    }
    return {
      rendered: "done",
      ...slackDoneCard(
        claim.body.locale ?? DEFAULT_USER_LOCALE,
        claim.body.link_url ?? null,
      ),
    };
  }
  const card = await store.card(claim);
  if (card === null) return null;
  const result = slackSettledResult(card.display);
  if (result !== null) {
    const settled = await checkedAside(() => slackSettledCard(card, guard));
    return settled === null
      ? null
      : { rendered: result === "paused" ? "now:held" : result, ...settled };
  }
  return {
    ...open,
    // A park moves the expiry the card was posted with.
    blocks: withPromptExpiry(open.blocks, card.display.expiresAt),
    text: slackGuardedCardText(claim.body.text, guard, {
      locale: claim.body.locale ?? DEFAULT_USER_LOCALE,
      kind: card.display.kind,
      linkUrl: claim.body.link_url ?? null,
    }),
  };
}

/** A reply as it went out, with the line it should carry now. */
async function drawReply(
  claim: SurfaceCardClaim,
  read: (() => ReturnType<SlackPostFootReader>) | undefined,
): Promise<DrawnCard | "keep" | null> {
  const now = await read?.();
  if (now === undefined) return "keep";
  if (now === null) return null;
  return {
    rendered: now.rendered,
    ...(now.instead === undefined
      ? await slackPostAgain(claim, now.foot, claim.aiLabel)
      : slackReplyInstead(now.instead)),
    whole: true,
    ...(now.gone ? { removed: true } : {}),
  };
}

export type SlackCardSettlePass = {
  due: number;
  claimed: number;
  sent: number;
  skipped: number;
  uncertain: number;
  deferred: number;
  abandoned: number;
  lost: number;
};

/**
 * Redraws posted cards whose request moved on: answered on the web, expired or
 * closed with its session. One writer per card at a time, under a lease; an
 * edit whose outcome is unknown is sent again a window later, so the card
 * converges on its request even when an old edit lands late. The press path
 * calls it for its own card with `only`.
 */
export async function settleSlackCards(deps: {
  store: SurfaceCardSettleStore;
  slack: Required<Pick<SlackBotApi, "updateMessage">> &
    Pick<SlackBotApi, "channelPlace" | "removeMessage"> &
    Partial<SlackDirectMessageApi>;
  botToken: (workspaceId: string, slackAppId: string) => Promise<string | null>;
  /**
   * The token kept of a deleted agent's app, which edits its routine drafts'
   * cards and does nothing else.
   */
  cardToken?: (
    workspaceId: string,
    slackAppId: string,
  ) => Promise<string | null>;
  logger: SlackInboxLogger;
  /**
   * Whether a session told of other channels may speak in the card's place
   * now. Without it such a card is left to the next pass.
   */
  mayTell?: (told: SurfaceToldPlace) => Promise<"yes" | "no" | "unknown">;
  /**
   * Whether the reader of a direct message on work of private channels is in
   * each now (`member_of`). Without it such a message is left to the next pass.
   */
  mayRead?: (
    claim: Pick<SurfaceCardClaim, "workspaceId" | "body">,
  ) => Promise<"yes" | "no" | "unknown">;
  /** As `mayTell`, of work moved to a code channel: null for any other row's. */
  codeChannels?:
    | {
        ofRow(
          rowId: string,
        ): Promise<{ may: CodeChannelJudged | undefined } | null>;
      }
    | undefined;
  /**
   * The card with the body those who read its channel now may be told. Without
   * it, a card says only what anyone may read.
   */
  forReaders?: (claim: SurfaceCardClaim) => Promise<SurfaceCardClaim>;
  /** The line under a reply or an open question; without it, none is redrawn. */
  foot?: SlackPostFootReader;
  /** For a started proposal's session link; none without it. */
  consoleOrigin?: string | null;
  batchSize: number;
  deadline: number;
  only?: { channelId: string; messageTs: string };
  now?: () => number;
}): Promise<SlackCardSettlePass> {
  const now = deps.now ?? Date.now;
  const timing = SLACK_CARD_SETTLE_TIMING;
  const pass: SlackCardSettlePass = {
    due: 0,
    claimed: 0,
    sent: 0,
    skipped: 0,
    uncertain: 0,
    deferred: 0,
    abandoned: 0,
    lost: 0,
  };
  const { store } = deps;
  if (deps.only === undefined) {
    await store.expireInflight({
      graceMs: timing.graceMs,
      windowMs: timing.windowMs,
    });
    pass.due = await store.markDue();
  }
  const tokenFor = async ({
    workspaceId,
    appId,
    dedupeKey,
  }: SurfaceCardClaim) =>
    (await deps.botToken(workspaceId, appId)) ??
    (dedupeKey.startsWith("routine_proposal:")
      ? ((await deps.cardToken?.(workspaceId, appId)) ?? null)
      : null);
  const failed = async (claim: SurfaceCardClaim, error: string) => {
    const attempts = claim.attempts + 1;
    if (attempts >= timing.maxAttempts) {
      await store.abandon(claim, error);
      pass.abandoned += 1;
      return;
    }
    await store.defer(claim, {
      retryInMs:
        timing.backoffMs[Math.min(attempts, timing.backoffMs.length) - 1] ??
        timing.retryMs,
      failed: true,
      error,
    });
    pass.deferred += 1;
  };
  while (now() < deps.deadline) {
    const batch = await store.claim({
      limit: deps.only === undefined ? deps.batchSize : 1,
      leaseMs: timing.leaseMs,
      graceMs: timing.graceMs,
      ...(deps.only === undefined ? {} : { only: deps.only }),
    });
    if (batch.length === 0) break;
    for (const claim of batch) {
      pass.claimed += 1;
      const ids = { id: claim.id, channel_id: claim.channelId };
      const reply = claim.kind === "reply";
      try {
        if (now() >= deps.deadline) {
          // Out of time: hand the row back for the next pass.
          await store.defer(claim, {
            retryInMs: 0,
            failed: false,
            error: null,
          });
          pass.deferred += 1;
          continue;
        }
        // A direct message changes only for a reader who may still be told.
        const reads = claim.body.member_of
          ? await deps.mayRead?.(claim)
          : "yes";
        // One that asks for an answer ends in words that say nothing of the
        // work, to whoever may not give it any more; while its reader is out
        // of the channel it stays, and is looked at for a while for their return.
        const asks = claim.dedupeKey.startsWith(APPROVAL_WAIT_DEDUPE_PREFIX);
        if (
          asks &&
          now() - Number(claim.messageTs) * 1000 < timing.readerAwaitedMs &&
          (reads === "no" ||
            (reads === "unknown" && claim.attempts + 1 >= timing.maxAttempts))
        ) {
          await store.defer(claim, {
            retryInMs: timing.readerBackMs,
            failed: false,
            error: reads === "no" ? "reader_gone" : "member_unconfirmed",
          });
          pass.deferred += 1;
          continue;
        }
        if (
          reads === "no" ||
          (claim.kind === "approval_dm" && !asks && claim.detached === true)
        ) {
          await store.abandon(claim, "reader_gone");
          pass.abandoned += 1;
          continue;
        }
        if (reads === undefined) {
          await store.defer(claim, {
            retryInMs: 1_000,
            failed: false,
            error: null,
          });
          pass.deferred += 1;
          continue;
        }
        if (reads === "unknown") {
          await failed(claim, "member_unconfirmed");
          continue;
        }
        const told = claim.told ? await deps.mayTell?.(claim.told) : "yes";
        const there =
          told === "yes" ? await deps.codeChannels?.ofRow(claim.id) : null;
        const may = there ? there.may : told;
        // A reply is only ever drawn again with its own words, so where they
        // may not be told any more it stays as it is.
        if (
          reply &&
          (claim.detached === true || may === "no" || deps.foot === undefined)
        ) {
          await store.abandon(claim, "reply_withheld");
          pass.abandoned += 1;
          continue;
        }
        // Left as it is while its request waits, and drawn without what was
        // asked and answered once it ends.
        if (
          may === undefined ||
          (may !== "yes" && !reply && (await store.turnWaits(claim)))
        ) {
          await store.defer(claim, {
            retryInMs: may === undefined ? 1_000 : timing.retryMs,
            failed: false,
            error: null,
          });
          pass.deferred += 1;
          continue;
        }
        if (may === "unknown" && claim.attempts + 1 < timing.maxAttempts) {
          await failed(claim, "channel_read_unconfirmed");
          continue;
        }
        const { foot } = deps;
        const post = {
          id: claim.id,
          channelId: claim.channelId,
          locale: claim.body.locale,
        };
        const botToken = await tokenFor(claim).catch(() => null);
        if (botToken === null) {
          await failed(claim, "no_bot_token");
          continue;
        }
        const drawn = reply
          ? await drawReply(claim, foot && (() => foot(post, botToken)))
          : await drawChoice(
              store,
              may === "yes"
                ? ((await deps.forReaders?.(claim)) ?? claim)
                : { ...claim, detached: true },
              deps.consoleOrigin ?? null,
              (ids) => publicChannelsOf(deps.slack, botToken, ids),
            );
        if (drawn === null) {
          deps.logger.warn("Slack card's request is gone; left as it is", ids);
          await store.abandon(claim, "request_gone");
          pass.abandoned += 1;
          continue;
        }
        if (
          drawn === "keep" ||
          (drawn.rendered === claim.rendered &&
            !claim.uncertain &&
            !claim.inherited)
        ) {
          if (await store.skip(claim)) pass.skipped += 1;
          else pass.lost += 1;
          continue;
        }
        // An open question's line leads back to the progress message.
        const under =
          drawn.rendered === "open" && claim.dedupeKey.startsWith("prompt:")
            ? (await foot?.(post, botToken).catch(() => null))?.foot
            : null;
        const line = under
          ? slackOutboxFoot({ text: "", foot: under })
          : drawn.foot;
        const startedAt = await store.beginSend(claim, timing.minLeaseLeftMs);
        if (startedAt === null) {
          pass.lost += 1;
          continue;
        }
        const { locale } = claim.body;
        // A routine draft's line names the person who asked, as it went out,
        // and a wait's went out with none.
        const label = claim.dedupeKey.startsWith("routine_proposal:")
          ? { requestedBy: claim.body.requested_by ?? null }
          : claim.body.wait_id !== undefined || claim.body.called
            ? undefined
            : claim.body.from === "agent" || AGENT_CARD.test(claim.dedupeKey)
              ? claim.aiLabel
              : slackWerftCardLabel(claim.aiLabel);
        const edit = async (blocks: unknown[]) => {
          // Slack edits a direct message by its own channel's id.
          const to = claim.body.by_dm
            ? (claim.surfaceUserId ?? claim.channelId)
            : claim.channelId;
          const at = {
            channelId: DIRECT.test(to)
              ? ((await deps.slack.openDirectMessage?.(botToken, to)) ?? to)
              : to,
            ts: claim.messageTs,
          };
          if (drawn.removed) {
            await deps.slack.removeMessage?.(botToken, at).catch((error) => {
              // Already gone is what was asked.
              if (
                !(error instanceof SlackApiError) ||
                error.code !== "message_not_found"
              ) {
                throw error;
              }
            });
            return;
          }
          await deps.slack.updateMessage(botToken, {
            ...at,
            ...(drawn.whole
              ? { text: drawn.text, blocks }
              : {
                  text: drawn.text + slackAiLabelSuffix(locale, label, line),
                  blocks: withSlackAiLabel(blocks, locale, label, line),
                }),
          });
        };
        let failure: Error | null = null;
        try {
          await edit(drawn.blocks);
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error));
        }
        // Blocks Slack refuses go once more as the card's text alone, which
        // slackCardText made safe as mrkdwn.
        if (
          failure instanceof SlackApiError &&
          failure.answered &&
          CARD_BAD_BLOCKS.has(failure.code)
        ) {
          failure = null;
          try {
            await edit(
              drawn.whole
                ? []
                : [
                    {
                      type: "section",
                      text: { type: "mrkdwn", text: drawn.text },
                    },
                  ],
            );
          } catch (error) {
            failure = error instanceof Error ? error : new Error(String(error));
            if (
              failure instanceof SlackApiError &&
              failure.answered &&
              CARD_BAD_BLOCKS.has(failure.code)
            ) {
              deps.logger.warn("Slack refused the card's blocks and text", {
                ...ids,
                code: failure.code,
              });
              await store.abandon(claim, failure.code);
              pass.abandoned += 1;
              continue;
            }
          }
        }
        if (failure === null) {
          const finished = await store
            .finish(claim, {
              rendered: drawn.rendered,
              uncertainRev: claim.uncertainRev,
              windowMs: timing.windowMs,
            })
            .catch(() => false);
          if (finished) {
            pass.sent += 1;
          } else {
            // Slack took it, but another writer may have edited since.
            await store.uncertain(claim, startedAt, timing.windowMs);
            pass.uncertain += 1;
          }
          continue;
        }
        const code = failure instanceof SlackApiError ? failure.code : "error";
        if (failure instanceof SlackRateLimitedError) {
          await store.defer(claim, {
            retryInMs: Math.max(
              timing.retryMs,
              failure.retryAfterSeconds * 1000,
            ),
            failed: false,
            error: code,
          });
          pass.deferred += 1;
        } else if (
          failure instanceof SlackApiError &&
          failure.answered &&
          code !== "timeout"
        ) {
          if (CARD_GONE.has(code)) {
            deps.logger.warn("Slack card can no longer be edited", {
              ...ids,
              code,
            });
            await store.abandon(claim, code);
            pass.abandoned += 1;
          } else {
            deps.logger.warn("Slack card edit failed", { ...ids, code });
            await failed(claim, code);
          }
        } else {
          deps.logger.warn("Slack card edit outcome unknown", { ...ids, code });
          await store.uncertain(claim, startedAt, timing.windowMs);
          pass.uncertain += 1;
        }
      } catch (error) {
        // One card's failure leaves the others, and the outbox, going.
        deps.logger.warn("Slack card step failed for a card", {
          ...ids,
          error,
        });
      }
    }
    if (deps.only !== undefined) break;
  }
  return pass;
}
