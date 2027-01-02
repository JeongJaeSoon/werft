import type { UserLocale } from "../access-control/auth.ts";
import { filledIn, slackLineText } from "../notices/slack-lines.ts";
import type {
  LookAroundSourceKind,
  LookAroundUnread,
} from "../routines/look-around.ts";

/** A place as a line names it: its kind and what it is called. */
export type LookAroundNamedPlace = {
  kind: LookAroundSourceKind;
  name: string;
  channelId?: string;
};

/** The places a run has to tell its channel of. */
export type LookAroundPlaceNews = {
  unread: readonly (LookAroundNamedPlace & { reason: LookAroundUnread })[];
  readable: readonly LookAroundNamedPlace[];
};

type Copy = {
  separator: string;
  because: string;
  place: Record<LookAroundSourceKind, string>;
  /** A channel that is not to be named. */
  unnamedChannel: string;
  reason: Record<LookAroundUnread, string>;
};

const COPY: Readonly<Record<UserLocale, Copy>> = {
  ko: {
    separator: ", ",
    because: "{place}({reason})",
    place: {
      code: "{name}의 코드",
      issues: "{name}의 이슈와 PR",
      ci: "{name}의 CI 결과",
      connector: "워크스페이스 MCP 서버 {name}",
      past_tasks: "이 에이전트의 지난 작업",
      channel: "Slack 채널 {name}",
    },
    unnamedChannel: "Slack 채널 하나",
    reason: {
      refused: "GitHub이 읽기를 거절함",
      failed: "읽다가 실패함",
      not_read: "이번에는 읽지 못했거나 읽지 않음",
      turned_off: "에이전트 설정에서 꺼졌거나 빠짐",
      not_yet: "아직 볼 수 없음",
      private_channel: "비공개 채널이거나 에이전트에게 보이지 않음",
      external_shared: "다른 회사와 공유된 채널",
      sharing_unconfirmed: "다른 회사와 공유됐는지 확인하지 못함",
      channel_off: "이 채널에서 에이전트가 꺼져 있음",
      not_in_channel: "에이전트가 채널에 들어가 있지 않음",
      outsiders_here: "제안을 올릴 채널에 회사 밖 사람이 있음",
      unavailable: "제때 읽지 못함",
    },
  },
  en: {
    separator: ", ",
    because: "{place} ({reason})",
    place: {
      code: "the code of {name}",
      issues: "issues and pull requests of {name}",
      ci: "CI results of {name}",
      connector: "workspace MCP server {name}",
      past_tasks: "this agent's past tasks",
      channel: "Slack channel {name}",
    },
    unnamedChannel: "a Slack channel",
    reason: {
      refused: "GitHub refused the read",
      failed: "reading it failed",
      not_read: "it could not be read, or was not read, this time",
      turned_off: "turned off or removed in the agent's settings",
      not_yet: "it cannot be read yet",
      private_channel: "it is private, or the agent cannot see it",
      external_shared: "another company shares it",
      sharing_unconfirmed:
        "whether another company shares it could not be checked",
      channel_off: "the agent is turned off there",
      not_in_channel: "the agent is not in it",
      outsiders_here:
        "someone from outside the company is in the channel proposals go to",
      unavailable: "it could not be read in time",
    },
  },
  ja: {
    separator: "、",
    because: "{place}（{reason}）",
    place: {
      code: "{name} のコード",
      issues: "{name} の Issue と PR",
      ci: "{name} の CI 結果",
      connector: "ワークスペースの MCP サーバー {name}",
      past_tasks: "このエージェントの過去の作業",
      channel: "Slack チャンネル {name}",
    },
    unnamedChannel: "Slack チャンネル1件",
    reason: {
      refused: "GitHub が読み取りを拒否",
      failed: "読み取りに失敗",
      not_read: "今回は読めなかったか、読まなかった",
      turned_off: "エージェントの設定でオフになったか、外されている",
      not_yet: "まだ確認できない",
      private_channel: "非公開チャンネルか、エージェントから見えないチャンネル",
      external_shared: "ほかの会社と共有されているチャンネル",
      sharing_unconfirmed: "ほかの会社と共有されているか確認できなかった",
      channel_off: "このチャンネルではエージェントがオフ",
      not_in_channel: "エージェントがチャンネルに参加していない",
      outsiders_here: "提案を投稿するチャンネルに社外の人がいる",
      unavailable: "時間内に読めなかった",
    },
  },
};

/**
 * What a look-around run tells its channel of the places it could not read,
 * and of those it can read again: `text` says only that there are some, neither
 * which nor how many, and `forMembers` names them, with why. With `routine`,
 * as a post of its own; without, under what the run proposed.
 */
export function lookAroundUnreadNotice(
  locale: UserLocale,
  news: LookAroundPlaceNews,
  routine?: string,
): { text: string; forMembers: string } {
  const copy = COPY[locale];
  const named = ({ kind, name }: LookAroundNamedPlace) =>
    kind === "channel" && name === ""
      ? copy.unnamedChannel
      : filledIn(copy.place[kind], { name });
  const lines = [
    {
      tells: "look_around.unread",
      places: news.unread.map((place) =>
        filledIn(copy.because, {
          place: named(place),
          reason: copy.reason[place.reason],
        }),
      ),
    },
    { tells: "look_around.readable", places: news.readable.map(named) },
  ] as const;
  const said = (of: "named" | "here" | "unnamed" | "unnamed_here") =>
    lines
      .filter(({ places }) => places.length > 0)
      .map(({ tells, places }) =>
        slackLineText(
          locale,
          tells,
          { name: routine ?? "", places: places.join(copy.separator) },
          of,
        ),
      )
      .join(locale === "ja" ? "" : " ");
  return routine === undefined
    ? { text: said("unnamed_here"), forMembers: said("here") }
    : { text: said("unnamed"), forMembers: said("named") };
}
