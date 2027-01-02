import {
  DEFAULT_USER_LOCALE,
  type RoutineSchedule,
  type UserLocale,
} from "@werft-ai/contracts";
import { textLanguage } from "@werft-ai/system";
import { nextRunAt, readRoutineSchedule } from "./routine-schedule.ts";
import type { NewScheduledWork } from "./scheduled-work-definition.ts";
import { type LocalDateTime, localDateTimeAt } from "./zoned-time.ts";

/** Slack starts a task within this many minutes of the time it is set to. */
const STARTS_WITHIN_MIN = 15;
const DAY_HOURS = 24;
const WORKDAYS = "1,2,3,4,5";

type Clock = { hour: number; minute: number };

/** How often, as Slack's own choices have it; null for what it has none of. */
type Often =
  | { every: "day" | "workday" }
  | { every: "week"; days: readonly number[] }
  | { every: "month"; day: number }
  | { every: "days"; count: number };

type Copy = {
  /** The hour and minute, with the half of the day unless `bare`. */
  clock(at: Clock, bare?: boolean): string;
  between(from: string, to: string): string;
  often(often: Often): string;
  how(when: { time: string; date: string | null; often: string }): string;
  zone(zone: string): string;
  starts(between: string): string;
  /** For a schedule Slack has no choice for. */
  tooOften: string;
  /** The first time of such a one. */
  first(date: string, time: string): string;
  /** Of one that repeats: Slack is told of no last day here. */
  noEnd: string;
  /**
   * Heads the words to paste: words that still say when or how often read,
   * sent as they are, as one more request to set it up. To the person it has
   * to read as nothing set yet.
   */
  doItNow: string;
  noTab: { assistant: string; none: string };
  channel: string;
  /**
   * Of an agent no Slack app is connected to: no tab, and no channel. Its
   * talk with its team is offered to those alone who may write there.
   */
  noSlack: {
    /** Over the words to paste. */
    assistant: string;
    assistantOrTalk: string;
    talk: string;
    none: string;
  };
};

/** What repeats: one time alone the agent sets by itself. */
type Repeating = Exclude<RoutineSchedule, { kind: "once" }>;

/** A day, with its year when it is not this one. */
const dateText = (
  locale: UserLocale,
  { year, month, day }: LocalDateTime,
  thisYear: number,
) =>
  new Intl.DateTimeFormat(locale, {
    ...(year === thisYear ? {} : { year: "numeric" }),
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(Date.UTC(year, month - 1, day));
// A Sunday: day `n` of the week is `n` days after it.
const SUNDAY_MS = Date.UTC(2026, 0, 4);
const weekdays = (locale: UserLocale, days: readonly number[], join: string) =>
  days
    .map((day) =>
      new Intl.DateTimeFormat(locale, {
        weekday: "long",
        timeZone: "UTC",
      }).format(SUNDAY_MS + day * 86_400_000),
    )
    .join(join);
const two = (part: number) => String(part).padStart(2, "0");
const twelve = (hour: number) => hour % 12 || 12;

const COPY: Record<UserLocale, Copy> = {
  ko: {
    clock: ({ hour, minute }, bare) =>
      `${bare ? "" : hour < 12 ? "오전 " : "오후 "}${twelve(hour)}시${minute === 0 ? "" : ` ${minute}분`}`,
    between: (from, to) => `${from}에서 ${to} 사이`,
    often(often) {
      switch (often.every) {
        case "day":
          return "매일로";
        case "workday":
          return "매주 평일로";
        case "week":
          return `매주 ${weekdays("ko", often.days, ", ")}로`;
        case "month":
          return `매월 ${often.day}일로`;
        case "days":
          return `${often.count}일마다 반복으로`;
      }
    },
    how: ({ time, date, often }) =>
      `나만 받으려면 Slack에서 저와의 DM 위쪽 ‘작업’ 탭에서 새 작업을 만드세요. 아래 글을 프롬프트에 붙여 넣고, 일정에서 [대신 특정 시간 설정]을 눌러 ${date === null ? "" : `${date} `}${time}${time.endsWith("분") ? "으로" : "로"}, 빈도는 ${often} 바꾸면 돼요.`,
    zone: (zone) => `시간대는 ${zone} 기준으로 고르세요.`,
    starts: (between) => `${between}에 시작돼요.`,
    tooOften:
      "나만 받으려면 Slack에서 저와의 DM 위쪽 ‘작업’ 탭에서 새 작업을 만들고 아래 글을 프롬프트에 붙여 넣으세요. 몇 시간마다 되풀이하는 빈도는 없으니, 받을 시각마다 작업을 하나씩 만들어야 해요.",
    first: (date, time) =>
      `첫 시각은 ${date} ${time}${time.endsWith("분") ? "이에요" : "예요"}.`,
    noEnd:
      "끝나는 날은 넣지 않았으니, 끝낼 날이 있으면 그날 작업을 직접 멈추세요.",
    doItNow:
      "지금 이 일을 한 번만 해 주세요. 새로 예약하지 말고 결과만 알려 주세요.",
    noTab: {
      assistant: "‘작업’ 탭이 보이지 않으면 Werft 비서에게 부탁하세요.",
      none: "‘작업’ 탭이 보이지 않으면 채널에서만 받을 수 있어요.",
    },
    channel:
      "팀과 함께 보려면 어느 채널에 올릴지 말해 주세요. 제가 루틴으로 만들게요.",
    noSlack: {
      assistant:
        "혼자 받으려면 아래 글에 받을 때를 덧붙여 Werft 비서에게 보내 주세요.",
      assistantOrTalk:
        "혼자 받으려면 아래 글에 받을 때를 덧붙여 Werft 비서에게 보내 주세요. 팀과 함께 봐도 되면 말해 주세요. 결과를 팀 대화에 올리는 루틴으로 만들겠습니다.",
      talk: "결과를 팀 대화에 올려도 되면 말해 주세요. 루틴으로 만들겠습니다.",
      none: "이 에이전트의 루틴은 팀 대화에 쓸 수 있는 사람만 만들 수 있습니다. 그 사람에게 부탁해 주세요.",
    },
  },
  en: {
    clock: ({ hour, minute }, bare) =>
      `${twelve(hour)}:${two(minute)}${bare ? "" : hour < 12 ? " AM" : " PM"}`,
    between: (from, to) => `between ${from} and ${to}`,
    often(often) {
      switch (often.every) {
        case "day":
          return "repeat every day";
        case "workday":
          return "repeat every weekday (Monday to Friday)";
        case "week":
          return `repeat every week on ${weekdays("en", often.days, ", ")}`;
        case "month":
          return `repeat every month on day ${often.day}`;
        case "days":
          return `repeat every ${often.count} days`;
      }
    },
    how: ({ time, date, often }) =>
      `To get this just for yourself, make a new task in the Tasks tab at the top of your DM with me in Slack. Paste the text below as its prompt. In its schedule, choose to set an exact time, set it to ${date === null ? "" : `${date} at `}${time}, and have it ${often}.`,
    zone: (zone) => `Choose ${zone} as the time zone.`,
    starts: (between) => `It starts ${between}.`,
    tooOften:
      "To get this just for yourself, make a new task in the Tasks tab at the top of your DM with me in Slack, and paste the text below as its prompt. A task cannot repeat every few hours, so make one for each time you want it.",
    first: (date, time) => `The first time is ${date} at ${time}.`,
    noEnd:
      "This sets no last day, so if you want it to end on one, stop the task yourself then.",
    doItNow:
      "Do this now, one time only. Do not schedule anything new, just tell me the result.",
    noTab: {
      assistant: "If you see no Tasks tab, ask the Werft Assistant instead.",
      none: "If you see no Tasks tab, you can get this in a channel only.",
    },
    channel:
      "To share it with your team, tell me which channel to post in and I will make it a routine.",
    noSlack: {
      assistant:
        "To get this just for yourself, add when you want it to the text below and send it to the Werft Assistant.",
      assistantOrTalk:
        "To get this just for yourself, add when you want it to the text below and send it to the Werft Assistant. If your team may see it too, tell me and I will make a routine that posts in the team conversation.",
      talk: "If the results may go in the team conversation, tell me and I will make a routine.",
      none: "Only people who can write in the team conversation can create routines for this agent. Please ask one of them.",
    },
  },
  ja: {
    clock: ({ hour, minute }, bare) =>
      `${bare ? "" : hour < 12 ? "午前" : "午後"}${hour % 12}時${minute === 0 ? "" : `${minute}分`}`,
    between: (from, to) => `${from}から${to}の間`,
    often(often) {
      switch (often.every) {
        case "day":
          return "毎日";
        case "workday":
          return "毎週平日（月曜日から金曜日）";
        case "week":
          return `毎週${weekdays("ja", often.days, "、")}`;
        case "month":
          return `毎月${often.day}日`;
        case "days":
          return `${often.count}日ごと`;
      }
    },
    how: ({ time, date, often }) =>
      `自分だけで受け取るには、Slackで私とのDMの上にあるタスクのタブで新しいタスクを作ってください。下の文をプロンプトに貼り付け、スケジュールで正確な時刻を指定する方を選んで${date ?? ""}${time}に、頻度を${often}にします。`,
    zone: (zone) => `タイムゾーンは${zone}を選んでください。`,
    starts: (between) => `${between}に始まります。`,
    tooOften:
      "自分だけで受け取るには、Slackで私とのDMの上にあるタスクのタブで新しいタスクを作り、下の文をプロンプトに貼り付けてください。数時間ごとに繰り返す頻度はないため、受け取りたい時刻ごとにタスクを1つずつ作ります。",
    first: (date, time) => `最初は${date}${time}です。`,
    noEnd:
      "終わる日は入れていないので、終えたい日があれば、その日に自分でタスクを止めてください。",
    doItNow:
      "今、この仕事を1回だけ行ってください。新しく予約はせず、結果だけを教えてください。",
    noTab: {
      assistant:
        "タスクのタブが見えないときは、Werft アシスタントに頼んでください。",
      none: "タスクのタブが見えないときは、チャンネルでだけ受け取れます。",
    },
    channel:
      "チームと一緒に見るには、どのチャンネルに投稿するかを教えてください。私がルーティンにします。",
    noSlack: {
      assistant:
        "自分だけで受け取るには、下の文に受け取りたい日時を書き足して、Werft アシスタントに送ってください。",
      assistantOrTalk:
        "自分だけで受け取るには、下の文に受け取りたい日時を書き足して、Werft アシスタントに送ってください。チームと一緒に見てもよければ教えてください。結果をチームの会話に投稿するルーティンを作成します。",
      talk: "結果をチームの会話に投稿してよければ教えてください。ルーティンを作成します。",
      none: "このエージェントのルーティンを作成できるのは、チームの会話に書ける人だけです。その人に依頼してください。",
    },
  },
};

function oftenOf(schedule: Repeating): Often | null {
  switch (schedule.kind) {
    case "daily":
      return { every: "day" };
    case "weekdays":
      return { every: "workday" };
    case "weekly": {
      const days = [...new Set(schedule.days)].sort((a, b) => a - b);
      if (days.length === 7) return { every: "day" };
      return days.join() === WORKDAYS
        ? { every: "workday" }
        : { every: "week", days };
    }
    case "monthly":
      return { every: "month", day: schedule.day };
    case "every_hours": {
      if (schedule.hours % DAY_HOURS !== 0) return null;
      const count = schedule.hours / DAY_HOURS;
      return count === 1 ? { every: "day" } : { every: "days", count };
    }
  }
}

function startsBetween(copy: Copy, from: Clock): string {
  const end = from.hour * 60 + from.minute + STARTS_WITHIN_MIN;
  const to = { hour: Math.floor(end / 60) % DAY_HOURS, minute: end % 60 };
  const bare = from.hour < 12 === to.hour < 12;
  return copy.between(copy.clock(from, bare), copy.clock(to, bare));
}

function toPaste(words: string): string {
  const fence = words.includes("```") ? "````" : "```";
  return `${fence}\n${words}\n${fence}`;
}

/**
 * What a person is told who wants something at a set time for themselves
 * alone: how they make it a task of their own in Slack, which no app can make
 * for them, with the words to paste. No app is told either whether their Slack
 * has that tab, so the end always says what to do without it. `timeZone` only
 * when it is not their own, which Slack takes by itself.
 */
function slackTaskHowTo(asked: {
  locale: UserLocale;
  instructions: string;
  schedule: Repeating;
  timeZone: string | null;
  /** Its first run by the clock it is set to. */
  first: LocalDateTime;
  /** Whether it starts later than how often it repeats would have it. */
  startsLater: boolean;
  thisYear: number;
  /** Whether they have the assistant to ask; null says nothing of it. */
  assistant: boolean | null;
}): string {
  const { instructions, schedule, timeZone, first } = asked;
  const { locale } = asked;
  const copy = COPY[locale];
  const joined = (sentences: string[]) =>
    sentences.join(locale === "ja" ? "" : " ");
  const [hour = 0, minute = 0] = schedule.time.split(":").map(Number);
  const often = oftenOf(schedule);
  const day = dateText(locale, first, asked.thisYear);
  const zone = timeZone === null ? [] : [copy.zone(timeZone)];
  const how =
    often === null
      ? [copy.tooOften, copy.first(day, copy.clock(first)), ...zone, copy.noEnd]
      : [
          copy.how({
            time: copy.clock({ hour, minute }),
            date:
              "date" in schedule && (often.every !== "day" || asked.startsLater)
                ? day
                : null,
            often: copy.often(often),
          }),
          ...zone,
          copy.starts(startsBetween(copy, { hour, minute })),
          copy.noEnd,
        ];
  return [
    joined(how),
    toPaste(`${copy.doItNow}\n${instructions}`),
    joined([
      ...(asked.assistant === null
        ? []
        : [copy.noTab[asked.assistant ? "assistant" : "none"]]),
      copy.channel,
    ]),
  ].join("\n\n");
}

const TOLD = {
  state: "nothing_made",
  note: "Nothing was made: they make this one themselves. `answer` is your whole answer: copy it out character by character, its code block and last sentences too, with nothing before or after it, also when you gave it to them before. Never say that something is set.",
} as const;

/** What an agent is told that was asked for one time alone, and no channel. */
export const ONE_TIME_BY = {
  conversation: {
    state: "nothing_made",
    note: "Nothing is set yet. For one time alone, start a task with spawn_task now: that task sets the time itself and answers here then. Until it has, never say that it is set.",
  },
  session: {
    state: "nothing_made",
    note: "Nothing was made. One time alone you set yourself, in this session: call set_follow_up, and a new turn starts here then.",
  },
} as const;

/**
 * What an agent is told that was asked for new work that repeats and no
 * channel: it makes none itself. Null for a time that never comes.
 */
export function ownWorkAnswer(
  {
    instructions,
    schedule,
    time_zone: named,
    language,
  }: Omit<NewScheduledWork, "schedule"> & {
    schedule: Exclude<NewScheduledWork["schedule"], { kind: "once" }>;
  },
  person: {
    timeZone: string | null;
    /**
     * Whether they have the assistant to ask; null where others read the
     * answer too, or may, and nothing is said of it.
     */
    assistant: boolean | null;
    /** Whether the agent's own Slack app is there to hold a task. */
    hasApp: boolean;
    /** Whether the console lets them make one in the agent's talk with its team. */
    teamTalk: boolean;
  },
  now: Date,
) {
  const read = readRoutineSchedule(schedule, named ?? person.timeZone ?? "UTC");
  if ("problem" in read) return null;
  const nextOf = (asked: RoutineSchedule) =>
    nextRunAt(asked, read.timeZone, now.getTime());
  const first = nextOf(read.schedule);
  if (first === null) return null;
  const locale = language ?? textLanguage(instructions) ?? DEFAULT_USER_LOCALE;
  if (!person.hasApp) {
    const { noSlack } = COPY[locale];
    if (!person.assistant) {
      return { ...TOLD, answer: person.teamTalk ? noSlack.talk : noSlack.none };
    }
    const how = person.teamTalk ? noSlack.assistantOrTalk : noSlack.assistant;
    return { ...TOLD, answer: `${how}\n\n${toPaste(instructions)}` };
  }
  const nextDaily = nextOf({ kind: "daily", time: read.schedule.time });
  return {
    ...TOLD,
    answer: slackTaskHowTo({
      locale,
      instructions,
      schedule: read.schedule as Repeating,
      first: localDateTimeAt(read.timeZone, first),
      startsLater: nextDaily !== null && first > nextDaily,
      thisYear: localDateTimeAt(read.timeZone, now.getTime()).year,
      timeZone:
        named === undefined || read.timeZone === person.timeZone
          ? null
          : read.timeZone,
      assistant: person.assistant,
    }),
  };
}
