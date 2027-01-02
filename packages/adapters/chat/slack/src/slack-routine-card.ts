import {
  DEFAULT_USER_LOCALE,
  type RoutineCardAct,
  type RoutineRunWhy,
  routineCardTitle,
  routineRunReason,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_SIGNS,
  type SlackBlockActionsPayload,
  type SlackNotice,
  type SlackNoticeMessage,
  type SlackRoutineCardValue,
  slackLineText,
  slackNoticeSaid,
  slackRoutineCardValueSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceOutboxClaim,
  SurfaceRoutineCard,
  SurfaceRoutineWords,
} from "@werft-ai/platform";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { button, escapeMrkdwn, mention, plain } from "./slack-prompts.ts";
import { routineScheduleWords } from "./slack-routine-proposal.ts";
import { slackSigned } from "./slack-werft-said.ts";

// Product copy of the card.
const COPY: Readonly<
  Record<
    UserLocale,
    {
      name: string;
      schedule: string;
      place: string;
      instructions: string;
      before: string;
      after: string;
      here: string;
      hereInThread: string;
      there: string;
      thereInThread: string;
      tooLong: string;
      unpressed: string;
      press: Record<RoutineCardAct, string>;
      done: Record<RoutineCardAct, string>;
    }
  >
> = {
  ko: {
    name: "이름",
    schedule: "때",
    place: "결과가 올라갈 곳",
    instructions: "작업 내용",
    before: "지금",
    after: "바뀐 뒤",
    here: "이 채널에 회차마다 새 스레드",
    hereInThread: "이 채널의 정해 둔 스레드",
    there: "{channel}에 회차마다 새 스레드",
    thereInThread: "{channel}의 정해 둔 스레드",
    tooLong:
      "작업 내용이 길어서 여기에 다 보일 수 없습니다. 웹 콘솔에서 이 대화를 열어 전체를 보고 눌러 주세요.",
    unpressed: "누르기 전에는 아무것도 바뀌지 않습니다.",
    press: {
      make: "시작",
      change: "바꾸기",
      stop: "멈추기",
      run_now: "지금 돌리기",
      resume: "다시 켜기",
    },
    done: {
      make: "루틴을 시작했습니다.",
      change: "루틴을 바꿨습니다.",
      stop: "루틴을 멈췄습니다.",
      run_now: "루틴을 한 번 돌렸습니다.",
      resume: "루틴을 다시 켰습니다.",
    },
  },
  ja: {
    name: "名前",
    schedule: "日時",
    place: "結果の投稿先",
    instructions: "作業内容",
    before: "今",
    after: "変更後",
    here: "このチャンネルに実行ごとに新しいスレッド",
    hereInThread: "このチャンネルの決まったスレッド",
    there: "{channel} に実行ごとに新しいスレッド",
    thereInThread: "{channel} の決まったスレッド",
    tooLong:
      "作業内容が長いため、ここにはすべて表示できません。Webコンソールでこの会話を開き、全文を確認してから押してください。",
    unpressed: "押すまで何も変わりません。",
    press: {
      make: "開始",
      change: "変更",
      stop: "停止",
      run_now: "今すぐ実行",
      resume: "再開",
    },
    done: {
      make: "ルーティンを開始しました。",
      change: "ルーティンを変更しました。",
      stop: "ルーティンを停止しました。",
      run_now: "ルーティンを1回実行しました。",
      resume: "ルーティンを再開しました。",
    },
  },
  en: {
    name: "Name",
    schedule: "When",
    place: "Results go to",
    instructions: "Task",
    before: "Now",
    after: "After",
    here: "A new thread in this channel each run",
    hereInThread: "A set thread in this channel",
    there: "A new thread in {channel} each run",
    thereInThread: "A set thread in {channel}",
    tooLong:
      "The task is too long to show here in full. Open this conversation in the web console, read all of it and press there.",
    unpressed: "Nothing changes until someone presses.",
    press: {
      make: "Start",
      change: "Change it",
      stop: "Pause it",
      run_now: "Run it now",
      resume: "Turn it on",
    },
    done: {
      make: "The routine was started.",
      change: "The routine was changed.",
      stop: "The routine was paused.",
      run_now: "The routine was run once.",
      resume: "The routine is back on.",
    },
  },
};

const SECTION_MAX = 2_900;
/** Letters of instructions one message holds beside the rest of the card. */
const SHOWN_MAX = 11_000;

const letters = (text: string) => [...text].length;

/** A label over a person's or an agent's words, whole, in as many sections. */
function wordsBlocks(label: string, text: string): unknown[] {
  const all = [...`${label}\n${text}`];
  const blocks: unknown[] = [];
  for (let at = 0; at < all.length; at += SECTION_MAX) {
    blocks.push({
      type: "section",
      text: plain(all.slice(at, at + SECTION_MAX).join("")),
    });
  }
  return blocks;
}

/**
 * The card as its row has it: what it changes, as it is and as it would be,
 * then all of the routine. The names and instructions are plain text, so
 * nothing written in them mentions anyone or links. One that cannot show all
 * of its instructions has no button: what is pressed is what was read.
 */
export function slackRoutineCardBlocks(
  card: SurfaceRoutineCard,
  locale: UserLocale,
): unknown[] {
  const copy = COPY[locale];
  const { before, after, act } = card;
  const when = (words: SurfaceRoutineWords) =>
    `${routineScheduleWords(words.schedule, locale)} (${words.time_zone})`;
  const line = (label: string, of: (words: SurfaceRoutineWords) => string) => {
    const now = of(after);
    const was = before === null ? now : of(before);
    return was === now
      ? `${label}: ${now}`
      : `${label}: ${was}\n  → ${copy.after}: ${now}`;
  };
  const channel =
    card.channel_id !== null && /^[A-Z0-9]+$/.test(card.channel_id)
      ? `<#${card.channel_id}>`
      : null;
  const place =
    channel === null
      ? card.in_thread
        ? copy.hereInThread
        : copy.here
      : (card.in_thread ? copy.thereInThread : copy.there).replace(
          "{channel}",
          channel,
        );
  const rewritten =
    before !== null && before.instructions !== after.instructions;
  const whole =
    letters(after.instructions) +
      (rewritten ? letters(before.instructions) : 0) <=
    SHOWN_MAX;
  const value: SlackRoutineCardValue = { c: card.id, v: card.version };
  return [
    {
      type: "section",
      text: plain(
        slackSigned("routine.card", routineCardTitle(locale, act, after.name)),
      ),
    },
    {
      type: "section",
      text: plain(
        [line(copy.name, ({ name }) => name), line(copy.schedule, when)].join(
          "\n",
        ),
      ),
    },
    {
      type: "context",
      elements: [
        { type: "mrkdwn", text: `${escapeMrkdwn(copy.place)}: ${place}` },
      ],
    },
    ...(!whole
      ? []
      : rewritten
        ? [
            ...wordsBlocks(
              `${copy.instructions} (${copy.before})`,
              before.instructions,
            ),
            ...wordsBlocks(
              `${copy.instructions} (${copy.after})`,
              after.instructions,
            ),
          ]
        : wordsBlocks(copy.instructions, after.instructions)),
    ...(card.done !== undefined
      ? [
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: [
                  `${SLACK_NOTICE_SIGNS.done} ${copy.done[act]}`,
                  ...(card.done.by === null ? [] : [mention(card.done.by)]),
                ].join(" · "),
              },
            ],
          },
        ]
      : whole
        ? [
            { type: "context", elements: [plain(copy.unpressed)] },
            {
              type: "actions",
              elements: [
                button(
                  copy.press[act],
                  SLACK_INTERACTION_ACTIONS.routineCardPress,
                  JSON.stringify(value),
                  act === "stop" ? "danger" : "primary",
                ),
              ],
            },
          ]
        : [{ type: "context", elements: [plain(copy.tooLong)] }]),
  ];
}

/** A row's card; null for any other row. */
export const slackRoutineCardRowBlocks = ({
  body,
}: Pick<SurfaceOutboxClaim, "body">): unknown[] | null =>
  body.routine_card === undefined
    ? null
    : slackRoutineCardBlocks(
        body.routine_card,
        body.locale ?? DEFAULT_USER_LOCALE,
      );

/** What a card's button came to for the person who pressed it. */
export type RoutineCardPressed =
  | "done"
  /** On again, and its runs post nothing in its channel. */
  | "done_unposted"
  | "changed"
  | "over"
  | "unlinked"
  | "no_right"
  | "no_right_to_make"
  | "not_in_channel"
  | "running"
  | "time_past"
  /** There is no such card of this agent's. */
  | "gone"
  | "unavailable"
  /** No run opens now, and why; `budget`: as much of it as they may read. */
  | { notOpened: RoutineRunWhy; budget?: SlackNotice };

/**
 * Judges the presser as the console would, and does what the card shows as
 * them: who asked for the card, and who else may press, count for nothing.
 */
export type RoutineCardPresser = {
  press(input: {
    agentId: string;
    workspaceId: string;
    slackAppId: string;
    teamId: string;
    slackUserId: string;
    channelId: string;
    cardId: string;
    version: number;
  }): Promise<RoutineCardPressed>;
};

/** After these the card says something else than it did. */
const REDRAWN: readonly RoutineCardPressed[] = [
  "done",
  "done_unposted",
  "changed",
  "over",
];

const TOLD = {
  done_unposted: "routineResumedUnposted",
  changed: "routineCardChanged",
  over: "routineCardOver",
  unlinked: "routineCardUnlinked",
  no_right: "routineCardNoRight",
  no_right_to_make: "routineProposalNoRight",
  not_in_channel: "routineCardNotInChannel",
  running: "routineCardRunning",
  time_past: "routineCardTimePast",
  gone: "pressOver",
  unavailable: "routineCardUnavailable",
} as const satisfies Record<
  Exclude<RoutineCardPressed, "done" | object>,
  SlackNoticeMessage
>;

function pressedValue(raw: string | undefined): SlackRoutineCardValue | null {
  try {
    return slackRoutineCardValueSchema.parse(JSON.parse(raw ?? ""));
  } catch {
    return null;
  }
}

/**
 * A card's button: answered at once, then the presser called once and the card
 * drawn as it is by then; whoever nothing was done for is told why, alone.
 */
export function createRoutineCardPress(
  host: PressHost & { cards: RoutineCardPresser | undefined },
) {
  return async function pressRoutineCard(
    agentId: string,
    app: PressApp,
    payload: SlackBlockActionsPayload,
    raw: string | undefined,
  ): Promise<SlackInteractionOutcome> {
    const value = pressedValue(raw);
    if (value === null) return host.ok("ignored");
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      try {
        // A presser that fails still owes the person a word.
        const outcome =
          (await host.cards
            ?.press({
              agentId,
              workspaceId: app.workspaceId,
              slackAppId: app.slackAppId,
              teamId: input.teamId,
              slackUserId: input.userId,
              channelId: input.channelId,
              cardId: value.c,
              version: value.v,
            })
            .catch((error: unknown) => {
              host.failed(pressed, error);
              return undefined;
            })) ?? "unavailable";
        const how =
          typeof outcome === "string"
            ? outcome
            : `not_opened:${outcome.notOpened}`;
        if (REDRAWN.includes(outcome)) {
          await host.settle(pressed, payload.message.ts);
        }
        if (outcome !== "done") {
          await host.tell(
            pressed,
            typeof outcome === "string"
              ? slackNoticeSaid(locale, { message: TOLD[outcome] })
              : outcome.budget
                ? slackNoticeSaid(locale, outcome.budget)
                : {
                    tells: "routineRunNotOpened",
                    text: slackLineText(locale, "routineRunNotOpened", {
                      reason: routineRunReason(locale, outcome.notOpened),
                    }),
                  },
          );
        }
        host.handled(agentId, host.ok(`routine_card:${how}`));
      } catch (error) {
        host.failed(pressed, error);
      }
    });
    return host.ok("accepted");
  };
}
