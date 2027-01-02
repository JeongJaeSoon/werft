import {
  DEFAULT_USER_LOCALE,
  isChannelThread,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  type SlackNoticeName,
  slackClock,
  slackNoticeShown,
  slackWerftWord,
} from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardRendered,
  SurfaceCardStanding,
} from "@werft-ai/platform";
import { slackPostAgain } from "./outbox-delivery.ts";
import { slackDmFoot } from "./slack-dm-foot.ts";
import { type SlackTextGuard, slackOutboxText } from "./slack-outbox-render.ts";
import { slackContextLine, slackTextSections } from "./slack-sections.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

const RUN_LINES = {
  ended: "routineRunEnded",
  stopped: "routineRunStopped",
  failed: "routineRunFailed",
  skipped: "routineRunSkipped",
} as const satisfies Record<
  NonNullable<SurfaceCardStanding["run"]>,
  SlackNoticeMessage
>;

/**
 * Whether the agent reads what is written where the post is without a mention:
 * in a direct message and in its own code channel, not in a channel's thread.
 */
export const readsEveryWord = ({
  channelId,
  threadTs,
}: Pick<SurfaceCardClaim, "channelId" | "threadTs">): boolean =>
  channelId.startsWith("D") ||
  (threadTs !== undefined && isChannelThread(threadTs));

/** How the thing came out, and the notice its post is from then on, if other. */
function resultOf(
  claim: SurfaceCardClaim,
  { standing, run, resumedAt }: SurfaceCardStanding,
): {
  tells?: SlackNoticeName;
  words: string | ((guard: SlackTextGuard) => string);
} {
  const { body } = claim;
  const { tells, over, locale = DEFAULT_USER_LOCALE } = body;
  if (run !== undefined) {
    const line = RUN_LINES[run];
    return {
      tells: line,
      words:
        over !== undefined && (run === "failed" || run === "skipped")
          ? (guard) => slackOutboxText({ text: over, locale }, guard)
          : SLACK_NOTICE_MESSAGES[locale][line],
    };
  }
  if (
    over !== undefined &&
    // Who had it go on is what its line says from then on.
    (standing !== "went_on" ||
      body.continue_run_id !== undefined ||
      tells === "workPausedHeavyTokenUse")
  ) {
    const { mention_user_ids = [] } = body;
    return {
      words: (guard) =>
        slackOutboxText({ text: over, locale, mention_user_ids }, guard),
    };
  }
  if (
    standing === "went_on" &&
    (body.resume_routine_id !== undefined ||
      tells?.startsWith("routinePaused") === true)
  ) {
    // Whoever turned it on may not be in the channel, so they are not named.
    const words =
      resumedAt === undefined
        ? slackWerftWord(locale, "wentOn")
        : slackWerftWord(locale, "resumed", { at: slackClock(resumedAt) });
    return { tells: "routineResumed", words };
  }
  if (tells === "listenChanged") {
    return { words: slackWerftWord(locale, "changedAgain") };
  }
  if (standing === "held" || standing === "paused") {
    const said = SLACK_NOTICE_MESSAGES[locale];
    const goesOn =
      standing === "paused"
        ? said.heldByPause
        : readsEveryWord(claim)
          ? said.heldForWords
          : said.heldForMention;
    const between = locale === "ja" ? "" : " ";
    return { words: `${said.reminderHeld}${between}${goesOn}` };
  }
  return {
    words: slackWerftWord(
      locale,
      standing === "went_on"
        ? "wentOn"
        : standing === "finished"
          ? "finished"
          : standing === "broke_off"
            ? "brokeOff"
            : "over",
    ),
  };
}

const hasButtons = (block: unknown) =>
  (block as { type?: unknown }).type === "actions";

/**
 * What the post of a notice that stands shows now, by the one standard its line
 * was written to: as its row says while its thing holds; once it does not, a
 * person's turn keeps its words and says how it came out where its buttons
 * were, and a line on what was under way goes. What lapsed says what is
 * so without what its answer would have brought. What waits for a person's next
 * words says so over its buttons. A muted thread's line on progress says that it
 * stopped.
 */
export async function slackNoticeNow(
  claim: SurfaceCardClaim,
  tells: SlackNoticeName,
  now: SurfaceCardStanding,
): Promise<
  | "keep"
  | {
      rendered: SurfaceCardRendered;
      text: string;
      blocks: unknown[];
      whole: true;
      removed?: true;
    }
> {
  const { standing, forNow } = now;
  if (standing === "up") {
    // Drawn again only where it may show other words than its row's.
    const says = `said:${tells}` as const;
    const { rendered, uncertain, inherited } = claim;
    if (!uncertain && !inherited && (rendered ?? says) === says) return "keep";
    const { text, blocks } = await slackPostAgain(
      claim,
      slackDmFoot(claim),
      claim.aiLabel,
    );
    return { rendered: says, text, blocks, whole: true };
  }
  if (standing === "muted") {
    const { mentionMuted } =
      SLACK_NOTICE_MESSAGES[claim.body.locale ?? DEFAULT_USER_LOCALE];
    return {
      rendered: "muted",
      text: mentionMuted,
      blocks: slackWerftSaid("mentionMuted", mentionMuted) ?? [],
      whole: true,
    };
  }
  if (
    slackNoticeShown(tells).later === "gone" ||
    // The account is there: its question takes this one's place.
    (tells === "account.connect" && standing === "went_on")
  ) {
    // Taken down, it could not come back.
    if (forNow) return "keep";
    return {
      rendered: standing,
      text: "",
      blocks: [],
      whole: true,
      removed: true,
    };
  }
  const rendered = forNow ? (`now:${standing}` as const) : standing;
  const result = resultOf(claim, now);
  const { link_url: _, connects: __, ...body } = claim.body;
  const foot = slackDmFoot(claim);
  if (standing === "lapsed" && !claim.detached) {
    const { blocks: ___, over = body.text, ...said } = body;
    const { text, blocks } = await slackPostAgain(
      {
        ...claim,
        body: {
          ...said,
          // Over its words, it says how their question ended.
          ...(body.over !== undefined && { tells: "account.connectLapsed" }),
          text: over,
        },
      },
      foot,
      claim.aiLabel,
    );
    return { rendered, text, blocks, whole: true };
  }
  const again = await slackPostAgain(
    { ...claim, body: { ...body, tells: result.tells ?? tells } },
    foot,
    claim.aiLabel,
  );
  const words =
    typeof result.words === "string" ? result.words : result.words(again.guard);
  const under = [slackContextLine(words)];
  // No longer its thread's to read: how it came out, and no more.
  if (claim.detached) {
    return { rendered, text: words, blocks: under, whole: true };
  }
  const said =
    again.blocks.length === 0 ? slackTextSections(again.text) : again.blocks;
  return {
    rendered,
    text: `${again.text}\n${words}`,
    // Too long for blocks, its text carries both.
    blocks:
      said === null
        ? []
        : [
            ...said.filter((block) => !hasButtons(block)),
            ...under,
            ...(standing === "held" || standing === "paused"
              ? said.filter(hasButtons)
              : []),
          ],
    whole: true,
  };
}
