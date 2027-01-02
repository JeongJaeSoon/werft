import type { Locale } from "../../messages/index.ts";

export interface UsageInitiatorSplitMessages {
  readonly title: string;
  readonly personStarted: string;
  readonly agentItself: string;
  /** Over each person's line, which counts their conversation calls alone. */
  readonly peopleCaption: string;
  /** An API from before the sessions' split: the three parts below. */
  readonly descriptionThree: string;
  readonly person: string;
  readonly agent: string;
  readonly session: string;
  /** A person's calls made on a key nobody owns. */
  readonly noPerson: string;
  readonly share: (label: string) => string;
  /** The conversation cost by kind, below the parts. */
  readonly kinds: string;
  readonly turn: string;
  readonly judgment: string;
  readonly summary: string;
  /** Calls from before the kind was recorded; shown only when not zero. */
  readonly other: string;
}

export const USAGE_INITIATOR_SPLIT_MESSAGES: Readonly<
  Record<Locale, UsageInitiatorSplitMessages>
> = {
  ko: {
    title: "시작한 쪽",
    personStarted: "사람이 시작",
    agentItself: "에이전트 스스로 (루틴, 타이머)",
    peopleCaption: "사람별 대화 호출",
    descriptionThree: "세 칸을 더하면 이 기간의 비용입니다",
    person: "사람",
    agent: "에이전트",
    session: "작업 세션",
    noPerson: "사람 없는 키",
    share: (label) => `${label} 비용 비율`,
    kinds: "대화 호출 비용의 종류",
    turn: "대화 턴",
    judgment: "대화 참여 판단",
    summary: "채널 요약",
    other: "기타",
  },
  en: {
    title: "Started by",
    personStarted: "Started by a person",
    agentItself: "The agent itself (routines, timers)",
    peopleCaption: "Conversation calls by person",
    descriptionThree: "The three add up to this period's cost",
    person: "People",
    agent: "Agent",
    session: "Task sessions",
    noPerson: "Key with no person",
    share: (label) => `${label} cost share`,
    kinds: "Conversation call cost by kind",
    turn: "Conversation turns",
    judgment: "Deciding to join in",
    summary: "Channel summaries",
    other: "Other",
  },
  ja: {
    title: "開始元",
    personStarted: "人が開始",
    agentItself: "エージェント自身(ルーティン・タイマー)",
    peopleCaption: "人別の会話呼び出し",
    descriptionThree: "3つを足すとこの期間のコストです",
    person: "人",
    agent: "エージェント",
    session: "作業セッション",
    noPerson: "個人に属さないキー",
    share: (label) => `${label}のコスト比率`,
    kinds: "会話呼び出し費用の種類",
    turn: "会話ターン",
    judgment: "会話参加の判断",
    summary: "チャンネル要約",
    other: "その他",
  },
};
