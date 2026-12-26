import type { UserLocale } from "../access-control/auth.ts";
import type {
  LookAroundSourceKind,
  LookAroundUnread,
} from "../routines/look-around.ts";

/** A place as a line names it: its kind and what it is called. */
export type LookAroundNamedPlace = {
  kind: LookAroundSourceKind;
  name: string;
};

type Copy = {
  /** In the run's own post, `{name}` its routine. */
  unread: string;
  readable: string;
  /** Under the run's proposals. */
  unreadHere: string;
  readableHere: string;
  separator: string;
  because: string;
  place: Record<LookAroundSourceKind, string>;
  reason: Record<LookAroundUnread, string>;
};

const COPY: Readonly<Record<UserLocale, Copy>> = {
  ko: {
    unread: "'{name}' 둘러보기가 보지 못한 곳이 있어요: {places}",
    readable: "'{name}' 둘러보기가 이제 볼 수 있는 곳이에요: {places}",
    unreadHere: "이번에 보지 못한 곳이 있어요: {places}",
    readableHere: "이제 볼 수 있는 곳이에요: {places}",
    separator: ", ",
    because: "{place}({reason})",
    place: {
      code: "{name}의 코드",
      issues: "{name}의 이슈와 PR",
      ci: "{name}의 CI 결과",
      connector: "워크스페이스 MCP 서버 {name}",
      past_tasks: "지난 작업의 기록",
      channel: "Slack 채널 {name}",
    },
    reason: {
      refused: "GitHub이 읽기를 거절했어요",
      failed: "읽다가 실패했어요",
      not_read: "두 회차 이어서 읽지 않았어요",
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
    separator: ", ",
    because: "{place} ({reason})",
    place: {
      code: "the code of {name}",
      issues: "issues and pull requests of {name}",
      ci: "CI results of {name}",
      connector: "workspace MCP server {name}",
      past_tasks: "the record of past tasks",
      channel: "Slack channel {name}",
    },
    reason: {
      refused: "GitHub refused the read",
      failed: "reading it failed",
      not_read: "not read two runs in a row",
      turned_off: "turned off or taken out in the agent's settings",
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
    unread: "見回り「{name}」が見られなかった場所があります: {places}",
    readable: "見回り「{name}」が見られるようになった場所です: {places}",
    unreadHere: "今回見られなかった場所があります: {places}",
    readableHere: "見られるようになった場所です: {places}",
    separator: "、",
    because: "{place}（{reason}）",
    place: {
      code: "{name} のコード",
      issues: "{name} の Issue と PR",
      ci: "{name} の CI 結果",
      connector: "ワークスペースの MCP サーバー {name}",
      past_tasks: "過去の作業の記録",
      channel: "Slack チャンネル {name}",
    },
    reason: {
      refused: "GitHub が読み取りを拒否しました",
      failed: "読み取りに失敗しました",
      not_read: "2回続けて読みませんでした",
      turned_off: "エージェントの設定でオフになったか、外されています",
      not_yet: "まだ見られません",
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
 * and of those it can read again: `text` names the places alone, and
 * `forMembers` says why too. With `routine`, as a post of its own; without,
 * under what the run proposed.
 */
export function lookAroundUnreadNotice(
  locale: UserLocale,
  news: {
    unread: readonly (LookAroundNamedPlace & { reason: LookAroundUnread })[];
    readable: readonly LookAroundNamedPlace[];
  },
  routine?: string,
): { text: string; forMembers: string } {
  const copy = COPY[locale];
  const named = ({ kind, name }: LookAroundNamedPlace) =>
    fill(copy.place[kind], { name });
  const said = (withReason: boolean) =>
    [
      ...(news.unread.length === 0
        ? []
        : [
            fill(routine === undefined ? copy.unreadHere : copy.unread, {
              name: routine ?? "",
              places: news.unread
                .map((place) =>
                  withReason
                    ? fill(copy.because, {
                        place: named(place),
                        reason: copy.reason[place.reason],
                      })
                    : named(place),
                )
                .join(copy.separator),
            }),
          ]),
      ...(news.readable.length === 0
        ? []
        : [
            fill(routine === undefined ? copy.readableHere : copy.readable, {
              name: routine ?? "",
              places: news.readable.map(named).join(copy.separator),
            }),
          ]),
    ].join(" · ");
  return { text: said(false), forMembers: said(true) };
}
