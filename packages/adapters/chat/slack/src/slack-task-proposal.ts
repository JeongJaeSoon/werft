import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackProposalValue,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceOutboxBody } from "@werft-ai/platform";
import { slackLookedAtLine } from "./slack-channels-read-line.ts";
import {
  button,
  escapeMrkdwn,
  linkElements,
  linkOf,
  mention,
  plain,
} from "./slack-prompts.ts";

// Product copy: how a proposal's post reads once its task's session opened.
const PROPOSAL_STARTED: Readonly<Record<UserLocale, string>> = {
  ko: "시작됨",
  ja: "開始済み",
  en: "Started",
};
export const VIEW_THREAD: Readonly<Record<UserLocale, string>> = {
  ko: "스레드 보기",
  ja: "スレッドを見る",
  en: "View thread",
};

// Product copy: what [Start] opens, said over it.
const PROPOSAL_STARTS: Readonly<
  Record<
    UserLocale,
    Record<"reads" | "changes" | "thisThread" | "newThread", string>
  >
> = {
  ko: {
    reads: "읽고 답하기만 하는 작업입니다.",
    changes: "파일이나 GitHub, 다른 서비스를 바꾸는 작업입니다.",
    thisThread: "시작하면 이 스레드에서 진행합니다.",
    newThread: "시작하면 새 스레드를 열어 진행합니다.",
  },
  ja: {
    reads: "読んで答えるだけの作業です。",
    changes: "ファイルやGitHub、ほかのサービスを変更する作業です。",
    thisThread: "開始すると、このスレッドで進めます。",
    newThread: "開始すると、新しいスレッドを開いて進めます。",
  },
  en: {
    reads: "This task only reads and answers.",
    changes: "This task changes files, GitHub or another service.",
    thisThread: "Once started, it goes on in this thread.",
    newThread: "Once started, it goes on in a new thread.",
  },
};

function startsLine(
  locale: UserLocale,
  { changes, new_thread }: NonNullable<SurfaceOutboxBody["starts"]>,
) {
  const copy = PROPOSAL_STARTS[locale];
  return {
    type: "context",
    elements: [
      ...(changes === undefined
        ? []
        : [plain(changes ? copy.changes : copy.reads)]),
      plain(new_thread ? copy.newThread : copy.thisThread),
    ],
  };
}

/** Where a look-around's proposal comes from, under its words; none said, none. */
const lookedAtBlocks = (locale: UserLocale, channelIds: string[] = []) =>
  channelIds.length === 0
    ? []
    : [
        {
          type: "context",
          elements: [
            { type: "mrkdwn", text: slackLookedAtLine(channelIds, locale) },
          ],
        },
      ];

/**
 * A task the agent proposes in a thread on its own: its words as plain text,
 * escaped in the notification text too, so they mention no one, what starting
 * it opens, and the [Start] button whoever presses asks for it, beside the one
 * that asks the channel to answer only when mentioned. A look-around's card
 * has [Start] alone: its routine runs on whatever the channel hears.
 */
export function slackTaskProposalMessage(input: {
  locale: UserLocale;
  proposalId: string;
  text: string;
  lookAround?: boolean;
  /** The channels a look-around's run read. */
  lookedAt?: string[] | undefined;
  /** Absent on a row from before it was kept. */
  starts?: SurfaceOutboxBody["starts"];
}): { text: string; blocks: unknown[] } {
  const value: SlackProposalValue = { p: input.proposalId };
  const section = plain(input.text);
  return {
    text: escapeMrkdwn(section.text),
    blocks: [
      { type: "section", text: section },
      ...lookedAtBlocks(input.locale, input.lookedAt),
      ...(input.starts === undefined
        ? []
        : [startsLine(input.locale, input.starts)]),
      {
        type: "actions",
        elements: [
          button(
            SLACK_NOTICE_MESSAGES[input.locale].proposalStart,
            SLACK_INTERACTION_ACTIONS.proposalStart,
            JSON.stringify(value),
            "primary",
          ),
          ...(input.lookAround
            ? []
            : [
                button(
                  SLACK_NOTICE_MESSAGES[input.locale].listenMentionOnly,
                  SLACK_INTERACTION_ACTIONS.listenMentionOnly,
                  JSON.stringify(value),
                ),
              ]),
        ],
      },
    ],
  };
}

/**
 * The same post once its proposal expired: its words as they were, a line
 * saying it expired, and no [Start] left to press.
 */
export function slackExpiredTaskProposalMessage(input: {
  locale: UserLocale;
  text: string;
  lookedAt?: string[] | undefined;
}): { text: string; blocks: unknown[] } {
  const section = plain(input.text);
  return {
    text: escapeMrkdwn(section.text),
    blocks: [
      { type: "section", text: section },
      ...lookedAtBlocks(input.locale, input.lookedAt),
      {
        type: "context",
        elements: [plain(SLACK_NOTICE_MESSAGES[input.locale].proposalExpired)],
      },
    ],
  };
}

/**
 * The same post once its task's session opened: its words as they were and
 * one line of who started it, the thread it works in when that is another,
 * and its session, as a settled card's, with no [Start] left to press. A
 * starter with no linked account goes unnamed.
 */
export function slackStartedTaskProposalMessage(input: {
  locale: UserLocale;
  text: string;
  lookedAt?: string[] | undefined;
  starterSlackUserId: string | null;
  threadUrl?: string | null;
  linkUrl: string | null;
}): { text: string; blocks: unknown[] } {
  const section = plain(input.text);
  return {
    text: escapeMrkdwn(section.text),
    blocks: [
      { type: "section", text: section },
      ...lookedAtBlocks(input.locale, input.lookedAt),
      slackStartedLine(input),
    ],
  };
}

/**
 * The line a started task's post ends with: who started it, its thread when
 * that is not the post's, and its session.
 */
export function slackStartedLine(input: {
  locale: UserLocale;
  starterSlackUserId: string | null;
  threadUrl?: string | null;
  linkUrl: string | null;
}) {
  const who =
    input.starterSlackUserId === null ? "" : mention(input.starterSlackUserId);
  const label = escapeMrkdwn(PROPOSAL_STARTED[input.locale]);
  const threadUrl = linkOf(input.threadUrl ?? null);
  return {
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `:white_check_mark: *${label}*${who === "" ? "" : ` · ${who}`}`,
      },
      ...(threadUrl === null
        ? []
        : [
            {
              type: "mrkdwn",
              text: `<${threadUrl}|${VIEW_THREAD[input.locale]}>`,
            },
          ]),
      ...linkElements(linkOf(input.linkUrl), input.locale),
    ],
  };
}
