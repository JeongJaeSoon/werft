import type { UserLocale } from "../access-control/auth.ts";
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
  /** In the run's own post, `{name}` its routine. */
  unread: string;
  readable: string;
  /** Under the run's proposals. */
  unreadHere: string;
  readableHere: string;
  /** The four again where the places go unnamed, however many they are. */
  unnamed: Record<
    "unread" | "readable" | "unreadHere" | "readableHere",
    string
  >;
  separator: string;
  because: string;
  place: Record<LookAroundSourceKind, string>;
  /** A channel that is not to be named. */
  unnamedChannel: string;
  reason: Record<LookAroundUnread, string>;
};

const COPY: Readonly<Record<UserLocale, Copy>> = {
  ko: {
    unread: "'{name}' 둘러보기가 보지 못한 곳이 있어요: {places}",
    readable: "'{name}' 둘러보기가 이제 볼 수 있어요: {places}",
    unreadHere: "이번에 보지 못한 곳이 있어요: {places}",
    readableHere: "이제 볼 수 있어요: {places}",
    unnamed: {
      unread:
        "'{name}' 둘러보기가 보지 못한 곳이 있어요. 콘솔의 회차 기록에서 확인할 수 있어요",
      readable: "'{name}' 둘러보기가 보지 못하던 곳을 이제 볼 수 있어요",
      unreadHere:
        "이번에 보지 못한 곳이 있어요. 콘솔의 회차 기록에서 확인할 수 있어요",
      readableHere: "보지 못하던 곳을 이제 볼 수 있어요",
    },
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
      refused: "GitHub이 읽기를 거절했어요",
      failed: "읽다가 실패했어요",
      not_read: "이번에는 읽지 못했거나 읽지 않았어요",
      turned_off: "에이전트 설정에서 꺼졌거나 빠졌어요",
      not_yet: "아직 볼 수 없어요",
      private_channel: "비공개 채널이거나 에이전트에게 보이지 않아요",
      external_shared: "다른 회사와 공유된 채널이에요",
      sharing_unconfirmed: "다른 회사와 공유됐는지 확인하지 못했어요",
      channel_off: "이 채널에서 에이전트가 꺼져 있어요",
      not_in_channel: "에이전트가 채널에 들어가 있지 않아요",
      outsiders_here: "제안을 올릴 채널에 회사 밖 사람이 있어요",
      unavailable: "제때 읽지 못했어요",
    },
  },
  en: {
    unread: "The '{name}' look-around could not look at: {places}",
    readable: "The '{name}' look-around can now look at: {places}",
    unreadHere: "Not looked at this time: {places}",
    readableHere: "It can now look at: {places}",
    unnamed: {
      unread:
        "The '{name}' look-around could not look at some places. See its runs in the console",
      readable:
        "The '{name}' look-around can now look at some places it could not before",
      unreadHere:
        "Some places were not looked at this time. See this run in the console",
      readableHere: "Some places that could not be looked at before now can be",
    },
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
    unread: "見回り「{name}」で確認できなかった場所があります: {places}",
    readable: "見回り「{name}」で確認できるようになりました: {places}",
    unreadHere: "今回確認できなかった場所があります: {places}",
    readableHere: "確認できるようになりました: {places}",
    unnamed: {
      unread:
        "見回り「{name}」で確認できなかった場所があります。コンソールの実行記録で確認できます",
      readable:
        "見回り「{name}」で確認できなかった場所が、確認できるようになりました",
      unreadHere:
        "今回確認できなかった場所があります。コンソールの実行記録で確認できます",
      readableHere: "確認できなかった場所が、確認できるようになりました",
    },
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
      refused: "GitHub が読み取りを拒否しました",
      failed: "読み取りに失敗しました",
      not_read: "今回は読めなかったか、読みませんでした",
      turned_off: "エージェントの設定でオフになったか、外されています",
      not_yet: "まだ確認できません",
      private_channel:
        "非公開チャンネルか、エージェントから見えないチャンネルです",
      external_shared: "ほかの会社と共有されているチャンネルです",
      sharing_unconfirmed: "ほかの会社と共有されているか確認できませんでした",
      channel_off: "このチャンネルではエージェントがオフです",
      not_in_channel: "エージェントがチャンネルに参加していません",
      outsiders_here: "提案を投稿するチャンネルに社外の人がいます",
      unavailable: "時間内に読めませんでした",
    },
  },
};

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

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
      : fill(copy.place[kind], { name });
  const lines = [
    {
      line: routine === undefined ? "unreadHere" : "unread",
      places: news.unread.map((place) =>
        fill(copy.because, {
          place: named(place),
          reason: copy.reason[place.reason],
        }),
      ),
    },
    {
      line: routine === undefined ? "readableHere" : "readable",
      places: news.readable.map(named),
    },
  ] as const;
  const said = (from: Copy | Copy["unnamed"]) =>
    lines
      .filter(({ places }) => places.length > 0)
      .map(({ line, places }) =>
        fill(from[line], {
          name: routine ?? "",
          places: places.join(copy.separator),
        }),
      )
      .join(" · ");
  return { text: said(copy.unnamed), forMembers: said(copy) };
}
