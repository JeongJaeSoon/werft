import {
  type AnswerChannelsRead,
  DEFAULT_USER_LOCALE,
  type LookAroundSourceKind,
  type RoutineSchedule,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackProposalValue,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  RoutineProposalPostsAt,
  SurfaceOutboxBody,
  SurfaceOutboxClaim,
  SurfaceRoutineProposalCard,
} from "@werft-ai/platform";
import { slackMadeFromSearchLine } from "./slack-channels-read-line.ts";
import { button, escapeMrkdwn, mention, plain } from "./slack-prompts.ts";
import { slackSigned } from "./slack-werft-said.ts";

/**
 * A routine as a person asked for it in a thread, before anyone turned it
 * on: the model's reading of the request, and what the server counted for
 * it when the card went up.
 */
export type SlackRoutineDraft = {
  name: string;
  instructions: string;
  schedule: RoutineSchedule;
  timeZone: string;
  /** Epoch ms of its first run, read in `timeZone`. */
  nextRunAt: number;
  /** Null: a new thread under a notice each run; set: this thread. */
  threadTs: string | null;
  /** The agent's routines on, and their runs within a day, this one counted. */
  counts: { on: number; runsWithinDay: number };
  runTokenMax: number | null;
  /** The places a look-around watches; absent for a task. */
  sources?: SurfaceRoutineProposalCard["sources"];
  /** The channels it was asked to watch and does not watch yet. */
  askedChannels?: SurfaceRoutineProposalCard["asked_channels"];
  /** The channels a search found what it was written from in. */
  foundBySearch?: AnswerChannelsRead;
  /**
   * Members alone read the card: it says which places cannot be read, and why.
   * Else it says only that there are some.
   */
  saysWhy?: boolean;
  /** Said in the place of the channel when its runs post elsewhere. */
  postsAt?: RoutineProposalPostsAt;
};

/** The draft an outbox row's routine card carries, as the card draws it. */
export function slackRoutineDraftOf(
  card: SurfaceRoutineProposalCard,
): SlackRoutineDraft {
  return {
    name: card.name,
    instructions: card.instructions,
    schedule: card.schedule,
    timeZone: card.time_zone,
    nextRunAt: Date.parse(card.next_run_at),
    threadTs: card.thread_ts,
    counts: { on: card.on_count, runsWithinDay: card.runs_within_day },
    runTokenMax: card.run_token_max,
    sources: card.sources,
    ...(card.asked_channels && { askedChannels: card.asked_channels }),
    ...(card.found_by_search && { foundBySearch: card.found_by_search }),
    saysWhy: card.says_why === true,
    ...(card.members_only && card.sources && { postsAt: "home" as const }),
  };
}

// The card's words are for members alone, and others may read it here.
const forMembersElsewhere = (card: SurfaceRoutineProposalCard | undefined) =>
  card?.members_only === true && card.says_why !== true;

/**
 * The body with nothing of its draft where not only members read it: the
 * words the card stands for go nowhere, its fallback text included.
 */
export const slackRoutineProposalBody = (
  body: SurfaceOutboxBody,
): SurfaceOutboxBody =>
  forMembersElsewhere(body.routine_proposal)
    ? { ...body, text: COPY[body.locale ?? DEFAULT_USER_LOCALE].proposed }
    : body;

/**
 * The card where its words are for members alone: that there is a proposal,
 * and [View], which opens it for a member. With no `proposalId`, over: how it
 * ended is not said either.
 */
function slackRoutineProposalLine(
  { locale = DEFAULT_USER_LOCALE }: Pick<SurfaceOutboxBody, "locale">,
  proposalId: string | null,
): { text: string; blocks: unknown[] } {
  const { proposed, view } = COPY[locale];
  return {
    text: proposed,
    blocks: [
      { type: "section", text: plain(proposed) },
      ...(proposalId === null
        ? []
        : [
            {
              type: "actions",
              elements: [
                button(
                  view,
                  SLACK_INTERACTION_ACTIONS.routineProposalView,
                  JSON.stringify({
                    p: proposalId,
                  } satisfies SlackProposalValue),
                ),
              ],
            },
          ]),
    ],
  };
}

/** The card once it is over, where its words are for members alone. */
export const slackOverRoutineProposalLine = (body: SurfaceOutboxBody) =>
  forMembersElsewhere(body.routine_proposal)
    ? slackRoutineProposalLine(body, null)
    : null;

/**
 * A `routine_proposal` outbox row's draft card with its [Start]; null for
 * any other row, and for one that holds no draft.
 */
export function slackRoutineProposalRowBlocks(
  claim: Pick<SurfaceOutboxClaim, "kind" | "body">,
): unknown[] | null {
  const card = claim.body.routine_proposal;
  if (claim.kind !== "routine_proposal" || card === undefined) return null;
  if (forMembersElsewhere(card)) {
    return slackRoutineProposalLine(claim.body, card.id).blocks;
  }
  return slackRoutineProposalMessage({
    locale: claim.body.locale ?? DEFAULT_USER_LOCALE,
    proposalId: card.id,
    text: claim.body.text,
    draft: slackRoutineDraftOf(card),
  }).blocks;
}

// Product copy of the draft card.
const COPY: Readonly<
  Record<
    UserLocale,
    {
      proposed: string;
      view: string;
      unposted: string;
      title: string;
      name: string;
      instructions: string;
      schedule: string;
      nextRun: string;
      place: string;
      placeChannel: string;
      placeThread: string;
      noAskAgain: string;
      counts: string;
      runTokenMax: string;
      // The lines that speak of runs, where the draft runs once.
      onlyOnce: {
        placeChannel: string;
        placeThread: string;
        noAskAgain: string;
        runTokenMax: string;
        lookAroundPlace: string;
      };
      started: string;
      ended: string;
      once: string;
      daily: string;
      weekdays: string;
      weekly: string;
      monthly: string;
      everyHours: string;
      daySeparator: string;
      lookAround: {
        title: string;
        sources: string;
        place: string;
        placeChannel: string;
        placeHome: string;
        readsOnly: string;
        // A channel is picked on the routine once it is made.
        source: Record<Exclude<LookAroundSourceKind, "channel">, string>;
        // Of the places the agent could not read as the draft was made: under
        // the whole list, naming none; the rest each under its own.
        someUnread: string;
        lacksPermission: string;
        turnedOff: string;
        noneReadable: string;
        // The channels named in the thread, and why none is watched yet.
        thisChannel: string;
        otherChannel: string;
        channelNotYet: string;
        channelPrivate: string;
      };
    }
  >
> = {
  ko: {
    proposed: "루틴을 제안했습니다",
    view: "보기",
    unposted:
      "이 채널에는 올리지 않습니다. 콘솔의 회차 기록에서 확인할 수 있습니다.",
    title: "루틴 초안: {name}",
    name: "이름",
    instructions: "작업 내용",
    schedule: "일정",
    nextRun: "다음 실행",
    place: "결과 자리",
    placeChannel: "이 채널에 회차마다 새 스레드",
    placeThread: "이 스레드에 이어 씀",
    noAskAgain: "켜면 멈출 때까지 회차마다 다시 묻지 않습니다.",
    counts: "이 에이전트에 켜진 루틴 {on}개, 하루 예상 {runs}번 (이것을 켜면)",
    runTokenMax:
      "한 회차 최대 토큰 {tokens}. 넘기면 하던 턴을 마치고 멈춥니다.",
    onlyOnce: {
      placeChannel: "이 채널에 새 스레드",
      placeThread: "이 스레드",
      noAskAgain: "켜면 정해진 시각에 다시 묻지 않고 한 번만 실행합니다.",
      runTokenMax: "최대 토큰 {tokens}. 넘기면 하던 턴을 마치고 멈춥니다.",
      lookAroundPlace:
        "이 스레드가 아니라 이 채널에 새 글로, 할 만한 일을 찾았을 때만",
    },
    started: "켜짐",
    ended: "에이전트가 삭제되어 이 루틴은 더 실행되지 않습니다.",
    once: "{date} {time} 한 번",
    daily: "매일 {time}",
    weekdays: "평일 {time}",
    weekly: "매주 {days} {time}",
    monthly: "매월 {day}일 {time}",
    everyHours: "{date} {time}부터 {hours}시간마다",
    daySeparator: ", ",
    lookAround: {
      title: "둘러보기 초안: {name}",
      sources: "볼 곳",
      place: "제안 자리",
      placeChannel: "이 채널에, 할 만한 일을 찾았을 때만",
      placeHome:
        "에이전트의 홈 채널에, 할 만한 일을 찾았을 때만. 올리지 못하면 콘솔의 회차 기록에서 확인할 수 있습니다.",
      readsOnly:
        "읽기만 합니다. 찾은 일은 제안으로만 올리고, 사람이 [시작]을 눌러야 시작합니다.",
      source: {
        code: "{name}의 코드",
        issues: "{name}의 이슈와 PR",
        ci: "{name}의 CI 결과",
        connector: "워크스페이스 MCP 서버 {name}",
        past_tasks: "이 에이전트의 지난 작업",
      },
      someUnread:
        "지금은 볼 수 없는 곳이 있습니다. 어느 곳인지는 켠 뒤 콘솔의 회차 기록에서 확인할 수 있습니다.",
      lacksPermission:
        "지금은 볼 수 없습니다. GitHub App에 읽기 권한이 없습니다: {permissions}",
      turnedOff:
        "지금은 볼 수 없습니다. ‘workflow 파일 고치고 CI 결과 보기’가 에이전트의 GitHub 설정에서 꺼져 있거나 워크스페이스에서 허용되지 않았습니다.",
      noneReadable:
        "지금은 볼 수 있는 곳이 하나도 없습니다. 이대로 켜면 아무 일도 찾지 못합니다.",
      thisChannel: "이 채널",
      otherChannel: "다른 채널",
      channelNotYet:
        "아직 보지 않습니다. 켠 뒤에 에이전트 관리자가 콘솔의 이 루틴 화면에서 [볼 채널]로 골라야 봅니다.",
      channelPrivate: "비공개 채널은 볼 곳으로 고를 수 없습니다.",
    },
  },
  ja: {
    proposed: "ルーティンを提案しました",
    view: "表示",
    unposted:
      "このチャンネルには投稿しません。コンソールの実行記録で確認できます。",
    title: "ルーティンの下書き: {name}",
    name: "名前",
    instructions: "作業内容",
    schedule: "スケジュール",
    nextRun: "次の実行",
    place: "結果の場所",
    placeChannel: "このチャンネルに実行ごとに新しいスレッド",
    placeThread: "このスレッドに続けて書く",
    noAskAgain: "開始すると、停止するまで実行のたびに確認しません。",
    counts:
      "このエージェントで有効なルーティン {on}件、1日の予定 {runs}回（これを開始した場合）",
    runTokenMax:
      "1回あたりの最大トークン {tokens}。超えると実行中のターンを終えて停止します。",
    onlyOnce: {
      placeChannel: "このチャンネルに新しいスレッド",
      placeThread: "このスレッド",
      noAskAgain: "開始すると、決めた時刻に確認せず1回だけ実行します。",
      runTokenMax:
        "最大トークン {tokens}。超えると実行中のターンを終えて停止します。",
      lookAroundPlace:
        "このスレッドではなくこのチャンネルに新しい投稿で、やる価値のある作業を見つけたときだけ",
    },
    started: "開始済み",
    ended: "エージェントが削除されたため、このルーティンはもう実行されません。",
    once: "{date} {time} に1回",
    daily: "毎日 {time}",
    weekdays: "平日 {time}",
    weekly: "毎週 {days} {time}",
    monthly: "毎月 {day}日 {time}",
    everyHours: "{date} {time} から {hours}時間ごと",
    daySeparator: "・",
    lookAround: {
      title: "見回りの下書き: {name}",
      sources: "見る場所",
      place: "提案の場所",
      placeChannel: "このチャンネルに、やる価値のある作業を見つけたときだけ",
      placeHome:
        "エージェントのホームチャンネルに、やる価値のある作業を見つけたときだけ。投稿できなかったときはコンソールの実行記録で確認できます。",
      readsOnly:
        "読み取りだけをします。見つけた作業は提案として出すだけで、人が［開始］を押すまで始めません。",
      source: {
        code: "{name} のコード",
        issues: "{name} の Issue と PR",
        ci: "{name} の CI 結果",
        connector: "ワークスペースの MCP サーバー {name}",
        past_tasks: "このエージェントの過去の作業",
      },
      someUnread:
        "いまは確認できない場所があります。どの場所かは、開始後にコンソールの実行記録で確認できます。",
      lacksPermission:
        "いまは確認できません。GitHub App に読み取り権限がありません: {permissions}",
      turnedOff:
        "いまは確認できません。「ワークフローファイルの編集と CI 結果の確認」が、エージェントの GitHub 設定でオフか、ワークスペースで許可されていません。",
      noneReadable:
        "いま確認できる場所が一つもありません。このまま開始しても、何も見つかりません。",
      thisChannel: "このチャンネル",
      otherChannel: "ほかのチャンネル",
      channelNotYet:
        "まだ見ません。開始後に、エージェントの管理者がコンソールのこのルーティンの画面の［見るチャンネル］で選ぶと見るようになります。",
      channelPrivate: "非公開チャンネルは見る場所に選べません。",
    },
  },
  en: {
    proposed: "Proposed a routine",
    view: "View",
    unposted: "Not posted in this channel. See its runs in the console.",
    title: "Routine draft: {name}",
    name: "Name",
    instructions: "Task",
    schedule: "Schedule",
    nextRun: "Next run",
    place: "Results go to",
    placeChannel: "A new thread in this channel each run",
    placeThread: "This thread, each run",
    noAskAgain:
      "Once started, it runs each time without asking again until it is paused.",
    counts:
      "Routines on for this agent: {on}. Expected runs a day: {runs} (once this one is started)",
    runTokenMax:
      "Up to {tokens} tokens per run. Past that, it finishes its turn and stops.",
    onlyOnce: {
      placeChannel: "A new thread in this channel",
      placeThread: "This thread",
      noAskAgain:
        "Once started, it runs one time at the set time, without asking again.",
      runTokenMax:
        "Up to {tokens} tokens. Past that, it finishes its turn and stops.",
      lookAroundPlace:
        "A new post in this channel, not this thread, only when it finds work worth doing",
    },
    started: "Started",
    ended: "The agent was deleted, so this routine no longer runs.",
    once: "Once on {date} at {time}",
    daily: "Every day at {time}",
    weekdays: "Weekdays at {time}",
    weekly: "Every {days} at {time}",
    monthly: "Day {day} of each month at {time}",
    everyHours: "Every {hours} hours from {date} {time}",
    daySeparator: ", ",
    lookAround: {
      title: "Look-around draft: {name}",
      sources: "Looks at",
      place: "Proposals go to",
      placeChannel: "This channel, only when it finds work worth doing",
      placeHome:
        "The agent's home channel, only when it finds work worth doing. If it can't be posted there, see its runs in the console.",
      readsOnly:
        "It only reads. Work it finds is proposed, and starts only when someone presses [Start].",
      source: {
        code: "The code of {name}",
        issues: "Issues and pull requests of {name}",
        ci: "CI results of {name}",
        connector: "Workspace MCP server {name}",
        past_tasks: "This agent's past tasks",
      },
      someUnread:
        "Some places cannot be read now. Once started, its runs in the console show which ones.",
      lacksPermission:
        "It cannot be read now. The GitHub App lacks read permission: {permissions}",
      turnedOff:
        'It cannot be read now. "Edit workflow files and read CI results" is off in the agent\'s GitHub settings, or the workspace does not allow it.',
      noneReadable:
        "None of these places can be read now. If you start it like this, it will find nothing.",
      thisChannel: "This channel",
      otherChannel: "Another channel",
      channelNotYet:
        "Not watched yet. Once it is started, a manager of the agent has to pick it with [Channels to watch] on this routine's page in the console.",
      channelPrivate:
        "A private channel can't be picked as a place to look at.",
    },
  },
};

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

// A Sunday: day `n` of the week is `n` days after it.
const SUNDAY_MS = Date.UTC(2026, 0, 4);

function weekdayNames(days: readonly number[], locale: UserLocale): string {
  const format = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    timeZone: "UTC",
  });
  return [...new Set(days)]
    .sort((a, b) => a - b)
    .map((day) => format.format(SUNDAY_MS + day * 86_400_000))
    .join(COPY[locale].daySeparator);
}

/**
 * A schedule in a person's words, its times as the routine's zone reads them,
 * `HH:MM` or as `clock` writes that.
 */
export function routineScheduleWords(
  schedule: RoutineSchedule,
  locale: UserLocale,
  clock: (time: string) => string = (time) => time,
): string {
  const copy = COPY[locale];
  const time = clock(schedule.time);
  switch (schedule.kind) {
    case "once":
      return fill(copy.once, { date: schedule.date, time });
    case "daily":
      return fill(copy.daily, { time });
    case "weekdays":
      return fill(copy.weekdays, { time });
    case "weekly":
      return fill(copy.weekly, {
        days: weekdayNames(schedule.days, locale),
        time,
      });
    case "monthly":
      return fill(copy.monthly, { day: String(schedule.day), time });
    case "every_hours":
      return fill(copy.everyHours, {
        hours: String(schedule.hours),
        date: schedule.date,
        time,
      });
  }
}

/** `YYYY-MM-DD HH:MM` of `at` on the clocks of `timeZone`. */
export function routineLocalTime(at: number, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

// A plain_text field holds 2,000 characters.
const FIELD_MAX = 2000;
const field = (label: string, value: string) =>
  plain(`${label}\n${value}`, FIELD_MAX);

// A section's text holds 3,000 characters.
const SECTION_MAX = 3000;
/**
 * The whole text in as many sections as it takes, so nobody starts a task
 * they could not read to its end: cut at a line's end or a space when one is
 * near, else between two characters. Only what it is cut at is left out.
 */
function wholeSections(text: string): unknown[] {
  const pieces: string[] = [];
  let left = text;
  while (left.length > SECTION_MAX) {
    const at = ["\n", " "]
      .map((mark) => left.lastIndexOf(mark, SECTION_MAX))
      .find((found) => found > SECTION_MAX / 2);
    // Never between the halves of one character.
    const half = /[\uD800-\uDBFF]/.test(left.charAt(SECTION_MAX - 1));
    const end = at ?? SECTION_MAX - (half ? 1 : 0);
    pieces.push(left.slice(0, end));
    left = left.slice(at === undefined ? end : end + 1);
  }
  // Slack refuses a section of nothing but space.
  return [...pieces, left]
    .filter((piece) => piece.trim() !== "")
    .map((piece) => ({ type: "section", text: plain(piece, SECTION_MAX) }));
}

type DraftSource = NonNullable<SlackRoutineDraft["sources"]>[number];
const unreadNow = (
  source: DraftSource,
): source is DraftSource & {
  unread: NonNullable<Extract<DraftSource, { name: string }>["unread"]>;
} => "unread" in source && source.unread !== undefined;

/**
 * What every form of the card says: the agent's words, then the draft, as
 * plain text, so nothing the model wrote mentions anyone or links. Where a
 * search found it is the server's own line, its channels linked.
 */
export function slackRoutineDraftBlocks(
  locale: UserLocale,
  text: string,
  draft: SlackRoutineDraft,
): unknown[] {
  const copy = COPY[locale];
  const { lookAround, onlyOnce } = copy;
  const once = draft.schedule.kind === "once";
  const runs = once ? onlyOnce : copy;
  const tokens = new Intl.NumberFormat(locale);
  const lines = [
    ...(draft.sources === undefined ? [] : [lookAround.readsOnly]),
    runs.noAskAgain,
    fill(copy.counts, {
      on: tokens.format(draft.counts.on),
      runs: tokens.format(draft.counts.runsWithinDay),
    }),
    ...(draft.runTokenMax === null
      ? []
      : [fill(runs.runTokenMax, { tokens: tokens.format(draft.runTokenMax) })]),
  ];
  return [
    { type: "section", text: plain(text) },
    {
      type: "section",
      fields: [
        field(copy.name, draft.name),
        field(
          copy.schedule,
          `${routineScheduleWords(draft.schedule, locale)} (${draft.timeZone})`,
        ),
        field(copy.nextRun, routineLocalTime(draft.nextRunAt, draft.timeZone)),
        draft.sources === undefined
          ? field(
              copy.place,
              draft.postsAt === "nowhere"
                ? copy.unposted
                : draft.threadTs === null
                  ? runs.placeChannel
                  : runs.placeThread,
            )
          : field(
              lookAround.place,
              draft.postsAt === "home"
                ? lookAround.placeHome
                : once
                  ? onlyOnce.lookAroundPlace
                  : lookAround.placeChannel,
            ),
      ],
    },
    ...(draft.sources === undefined
      ? []
      : [
          {
            type: "section",
            text: plain(
              [
                lookAround.sources,
                ...draft.sources.flatMap((source) => {
                  const named = fill(lookAround.source[source.kind], {
                    name: "name" in source ? source.name : "",
                  });
                  if (draft.saysWhy !== true || !unreadNow(source)) {
                    return [named];
                  }
                  return [
                    named,
                    `  ↳ ${
                      source.unread === "turned_off"
                        ? lookAround.turnedOff
                        : fill(lookAround.lacksPermission, {
                            permissions: source.unread.lacks.join(", "),
                          })
                    }`,
                  ];
                }),
                ...(draft.askedChannels ?? []).flatMap((channel) => [
                  "here" in channel
                    ? lookAround.thisChannel
                    : channel.name === ""
                      ? lookAround.otherChannel
                      : `#${channel.name}`,
                  `  ↳ ${
                    "here" in channel && channel.here === "private"
                      ? lookAround.channelPrivate
                      : lookAround.channelNotYet
                  }`,
                ]),
                // An empty list hides nothing from anyone.
                ...(draft.sources.length === 0 ||
                (draft.saysWhy === true && draft.sources.every(unreadNow))
                  ? [lookAround.noneReadable]
                  : []),
              ].join("\n"),
            ),
          },
          ...(draft.saysWhy !== true && draft.sources.some(unreadNow)
            ? [{ type: "context", elements: [plain(lookAround.someUnread)] }]
            : []),
        ]),
    ...wholeSections(`${copy.instructions}\n${draft.instructions}`),
    ...(draft.foundBySearch === undefined
      ? []
      : [
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: slackMadeFromSearchLine(draft.foundBySearch, locale),
              },
            ],
          },
        ]),
    { type: "context", elements: lines.map((line) => plain(line)) },
  ];
}

const fallbackOf = (locale: UserLocale, draft: SlackRoutineDraft) => {
  const { title, lookAround } = COPY[locale];
  return escapeMrkdwn(
    fill(draft.sources === undefined ? title : lookAround.title, {
      name: draft.name,
    }),
  );
};

/** The draft card a person turns the routine on from: its [Start] at the end. */
export function slackRoutineProposalMessage(input: {
  locale: UserLocale;
  proposalId: string;
  text: string;
  draft: SlackRoutineDraft;
}): { text: string; blocks: unknown[] } {
  const value: SlackProposalValue = { p: input.proposalId };
  return {
    text: fallbackOf(input.locale, input.draft),
    blocks: [
      ...slackRoutineDraftBlocks(input.locale, input.text, input.draft),
      {
        type: "actions",
        elements: [
          button(
            SLACK_NOTICE_MESSAGES[input.locale].proposalStart,
            SLACK_INTERACTION_ACTIONS.routineProposalStart,
            JSON.stringify(value),
            "primary",
          ),
        ],
      },
    ],
  };
}

type OverCard = { locale: UserLocale; text: string; draft: SlackRoutineDraft };

/** The draft, and a last line of how it ended in the place of [Start]. */
const overMessage = (
  input: OverCard,
  how: string,
): { text: string; blocks: unknown[] } => ({
  text: fallbackOf(input.locale, input.draft),
  blocks: [
    ...slackRoutineDraftBlocks(input.locale, input.text, input.draft),
    { type: "context", elements: [plain(how)] },
  ],
});

/** The same card once its time to start passed: the draft, and no [Start]. */
export const slackExpiredRoutineProposalMessage = (input: OverCard) =>
  overMessage(input, SLACK_NOTICE_MESSAGES[input.locale].proposalExpired);

/** The same card once the routine ended with its deleted agent. */
export const slackEndedRoutineProposalMessage = (input: OverCard) =>
  overMessage(
    input,
    slackSigned("schedule.routine_stopped", COPY[input.locale].ended),
  );

/**
 * The same card once someone turned the routine on: the draft, and one line
 * of who did, with no [Start] left. A starter with no checked id goes unnamed.
 */
export function slackStartedRoutineProposalMessage(input: {
  locale: UserLocale;
  text: string;
  draft: SlackRoutineDraft;
  starterSlackUserId: string | null;
}): { text: string; blocks: unknown[] } {
  const who =
    input.starterSlackUserId === null ? "" : mention(input.starterSlackUserId);
  const label = escapeMrkdwn(COPY[input.locale].started);
  return {
    text: fallbackOf(input.locale, input.draft),
    blocks: [
      ...slackRoutineDraftBlocks(input.locale, input.text, input.draft),
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `:white_check_mark: *${label}*${who === "" ? "" : ` · ${who}`}`,
          },
        ],
      },
    ],
  };
}
