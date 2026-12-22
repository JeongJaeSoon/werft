import type { Locale } from "../../messages/index.ts";

export interface UsageInitiatorSplitMessages {
  readonly title: string;
  /** The two parts, sessions and conversation calls alike. */
  readonly description: string;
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
    title: "누가 시작했나",
    description: "두 줄을 더하면 이 기간의 비용입니다",
    personStarted: "사람이 시작",
    agentItself: "에이전트 스스로 (루틴, 타이머)",
    peopleCaption: "그 가운데 대화 호출, 사람별",
    descriptionThree: "세 칸을 더하면 이 기간의 비용입니다",
    person: "사람",
    agent: "에이전트",
    session: "작업 세션",
    noPerson: "사람 없는 key",
    share: (label) => `${label} 비용 비율`,
    kinds: "대화 호출 비용의 종류",
    turn: "대화 턴",
    judgment: "끼어들지 판단",
    summary: "채널 요약",
    other: "기타",
  },
  en: {
    title: "Who started it",
    description: "The two add up to this period's cost",
    personStarted: "Started by a person",
    agentItself: "The agent itself (routines, timers)",
    peopleCaption: "Conversation calls among them, by person",
    descriptionThree: "The three add up to this period's cost",
    person: "People",
    agent: "Agent",
    session: "Task sessions",
    noPerson: "Key with no person",
    share: (label) => `${label} cost share`,
    kinds: "Conversation call cost by kind",
    turn: "Conversation turns",
    judgment: "Judgments",
    summary: "Channel summaries",
    other: "Other",
  },
  ja: {
    title: "誰が始めたか",
    description: "2行を足すとこの期間のコストです",
    personStarted: "人が開始",
    agentItself: "エージェント自身(ルーティン・タイマー)",
    peopleCaption: "そのうち会話呼び出し、人別",
    descriptionThree: "3つを足すとこの期間のコストです",
    person: "人",
    agent: "エージェント",
    session: "作業セッション",
    noPerson: "人のいないキー",
    share: (label) => `${label}のコスト比率`,
    kinds: "会話呼び出し費用の種類",
    turn: "会話ターン",
    judgment: "判断",
    summary: "チャンネル要約",
    other: "その他",
  },
};
