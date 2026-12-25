import type { Locale } from "../../messages/index.ts";
import { OPERATIONS_MESSAGES } from "./messages.ts";
import type { UsageSplit } from "./usage-filters.tsx";

export interface UsageBreakdownMessages {
  /** The card's title, after the split the page picked. */
  readonly title: (split: UsageSplit) => string;
  /** The first column's head. */
  readonly head: Readonly<Record<UsageSplit, string>>;
  /** The row of sessions no person started: a routine's, a bare key's. */
  readonly noPerson: string;
  /** The row of the agents no team manages. */
  readonly noTeam: string;
  readonly emptyPerson: string;
  readonly emptyTeam: string;
  /** The row the rows past the first ten are summed in. */
  readonly rest: (count: string) => string;
  readonly showAll: string;
  /** Under the split by model, which holds no conversation calls. */
  readonly sessionsOnly: string;
  /** The rest's share of the whole cost. */
  readonly ofAll: (percent: string) => string;
  readonly find: string;
  readonly noMatch: string;
  /** Read out after a search: how many names match. */
  readonly found: (count: string) => string;
}

// The split buttons' names.
const HEAD = {
  ko: OPERATIONS_MESSAGES.ko.usageFilters.splits,
  en: OPERATIONS_MESSAGES.en.usageFilters.splits,
  ja: OPERATIONS_MESSAGES.ja.usageFilters.splits,
};

export const USAGE_BREAKDOWN_MESSAGES: Readonly<
  Record<Locale, UsageBreakdownMessages>
> = {
  ko: {
    title: (split) => `${HEAD.ko[split]} 나눠 보기`,
    head: HEAD.ko,
    noPerson: "사람 없이 시작",
    noTeam: "팀 없음",
    emptyPerson: "이 기간에 비용을 쓴 사람이 없습니다.",
    emptyTeam: "이 기간에 비용을 쓴 팀이 없습니다.",
    rest: (count) => `나머지 ${count}개`,
    showAll: "모두 보기",
    sessionsOnly:
      "세션 비용만 모델별로 나눕니다. 대화 비용은 들어 있지 않습니다.",
    ofAll: (percent) => `전체의 ${percent}`,
    find: "이름으로 찾기",
    noMatch: "맞는 이름이 없습니다",
    found: (count) => `맞는 이름 ${count}개`,
  },
  en: {
    title: (split) => `${HEAD.en[split]} breakdown`,
    head: HEAD.en,
    noPerson: "Not started by a person",
    noTeam: "No team",
    emptyPerson: "No person spent anything in this period.",
    emptyTeam: "No team spent anything in this period.",
    rest: (count) => `${count} more`,
    showAll: "Show all",
    sessionsOnly:
      "Only session costs are split by model. Conversation costs are not included.",
    ofAll: (percent) => `${percent} of all`,
    find: "Find by name",
    noMatch: "No name matches",
    found: (count) =>
      count === "1" ? "1 name matches" : `${count} names match`,
  },
  ja: {
    // Japanese joins the split's name and 別の内訳 without a space.
    title: (split) => `${HEAD.ja[split]}別の内訳`,
    head: HEAD.ja,
    noPerson: "人以外が開始",
    noTeam: "チームなし",
    emptyPerson: "この期間に費用を使った人はいません。",
    emptyTeam: "この期間に費用を使ったチームはありません。",
    rest: (count) => `残り ${count} 件`,
    showAll: "すべて表示",
    sessionsOnly:
      "モデル別に分けるのはセッションのコストだけです。会話のコストは含みません。",
    ofAll: (percent) => `全体の${percent}`,
    find: "名前で検索",
    noMatch: "一致する名前はありません",
    found: (count) => `一致する名前 ${count} 件`,
  },
};
