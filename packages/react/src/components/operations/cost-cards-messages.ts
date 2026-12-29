import type { SecurityLevel } from "@werft-ai/contracts";

import type { Locale } from "../../messages/index.ts";

/** The words of the cost tab's smaller cards. */
export interface CostCardsMessages {
  readonly review: {
    readonly title: string;
    /** Read out for the count beside the title. */
    readonly found: (count: number) => string;
    readonly none: string;
    /** Calls on models without a price. */
    readonly unpriced: (calls: string) => string;
    readonly unpricedNote: string;
    /** Calls on models an owner set to cost nothing. */
    readonly zeroed: (calls: string) => string;
    readonly zeroedNote: (tokens: string) => string;
    readonly modelCalls: (model: string, calls: string) => string;
    readonly moreModels: (count: number) => string;
    readonly models: string;
  };
  /** The columns shared with the sessions holding a seat take its words. */
  readonly topSessions: {
    readonly title: string;
    readonly cost: string;
    readonly tokens: string;
    readonly runTime: string;
    readonly startedAt: string;
    /** A cost that some of the session's use is missing from. */
    readonly atLeast: (cost: string) => string;
    /** The session list's words for an agent the viewer is not told of. */
    readonly hiddenAgent: string;
    readonly empty: string;
    readonly note: string;
  };
  readonly sessionLimits: {
    readonly title: string;
    readonly cost: string;
    readonly tokens: string;
    readonly none: string;
    readonly note: string;
  };
  readonly seatTime: {
    readonly level: string;
    readonly team: string;
    readonly agents: string;
    readonly time: string;
    readonly levels: Readonly<Record<SecurityLevel, string>>;
    readonly agentCount: (count: string) => string;
    readonly hours: (hours: string) => string;
    readonly empty: string;
    readonly note: string;
  };
}

export const COST_CARDS_MESSAGES: Readonly<Record<Locale, CostCardsMessages>> =
  {
    ko: {
      review: {
        title: "살펴볼 것",
        found: (count) => `${count}건`,
        none: "이 기간에는 살펴볼 것이 없습니다.",
        unpriced: (calls) => `단가가 없는 모델 호출 ${calls}건`,
        unpricedNote: "비용에 들어가지 않았습니다.",
        zeroed: (calls) => `오너가 $0으로 바꾼 모델 호출 ${calls}건`,
        zeroedNote: (tokens) => `토큰 ${tokens}. 예산에서는 정가로 뺍니다.`,
        modelCalls: (model, calls) => `${model} ${calls}건`,
        moreModels: (count) => `외 ${count}개`,
        models: "AI 모델",
      },
      topSessions: {
        title: "비용이 큰 세션",
        cost: "비용",
        tokens: "토큰",
        runTime: "실행 시간",
        startedAt: "시작한 날",
        atLeast: (cost) => `${cost} 이상`,
        hiddenAgent: "볼 수 없는 에이전트",
        empty: "보여 줄 세션이 없습니다.",
        note: "아직 세지 못한 비용이 있으면 '이상'으로 적습니다.",
      },
      sessionLimits: {
        title: "세션 하나의 최대치",
        cost: "비용",
        tokens: "토큰",
        none: "없음",
        note: "비용이나 토큰을 다 쓰면 그 세션에는 더 맡길 수 없습니다. 새 세션으로 이어 갑니다. 이 값은 오너가 정합니다.",
      },
      seatTime: {
        level: "실행 격리 수준",
        team: "팀",
        agents: "에이전트",
        time: "자리 시간",
        levels: { reduced: "가벼움", standard: "표준", highest: "전용 VM" },
        agentCount: (count) => `${count}개`,
        hours: (hours) => `${hours}시간`,
        empty: "이 기간에 자리를 쓴 세션이 없습니다.",
        note: "정리된 세션의 자리는 빠집니다.",
      },
    },
    en: {
      review: {
        title: "Worth a look",
        found: (count) => (count === 1 ? "1 item" : `${count} items`),
        none: "Nothing to look at in this period.",
        unpriced: (calls) =>
          calls === "1"
            ? "1 call on a model without a price"
            : `${calls} calls on models without a price`,
        unpricedNote: "Not in the cost.",
        zeroed: (calls) =>
          calls === "1"
            ? "1 call on a model an owner set to $0"
            : `${calls} calls on models an owner set to $0`,
        zeroedNote: (tokens) =>
          `${tokens} tokens. Budgets count them at list price.`,
        modelCalls: (model, calls) => `${model} ${calls}`,
        moreModels: (count) => `and ${count} more`,
        models: "AI models",
      },
      topSessions: {
        title: "Costliest sessions",
        cost: "Cost",
        tokens: "Tokens",
        runTime: "Run time",
        startedAt: "Started",
        atLeast: (cost) => `At least ${cost}`,
        hiddenAgent: "Agent you can't view",
        empty: "There are no sessions to show.",
        note: '"At least" marks a session with cost not counted yet.',
      },
      sessionLimits: {
        title: "Most one session may use",
        cost: "Cost",
        tokens: "Tokens",
        none: "None",
        note: "Once the cost or the tokens are used up, that session takes no more work. Go on in a new one. An owner sets these values.",
      },
      seatTime: {
        level: "Execution isolation level",
        team: "Team",
        agents: "Agents",
        time: "Seat hours",
        levels: {
          reduced: "Light",
          standard: "Standard",
          highest: "Dedicated VM",
        },
        agentCount: (count) => count,
        hours: (hours) => `${hours} h`,
        empty: "No session held a seat in this period.",
        note: "Seats of cleaned-up sessions are left out.",
      },
    },
    ja: {
      review: {
        title: "確認したい点",
        found: (count) => `${count}件`,
        none: "この期間に確認する点はありません。",
        unpriced: (calls) => `単価のないモデルの呼び出し${calls}件`,
        unpricedNote: "費用に含まれていません。",
        zeroed: (calls) => `オーナーが$0にしたモデルの呼び出し${calls}件`,
        zeroedNote: (tokens) =>
          `${tokens}トークン。予算からは定価で差し引きます。`,
        modelCalls: (model, calls) => `${model} ${calls}件`,
        moreModels: (count) => `他${count}個`,
        models: "AI モデル",
      },
      topSessions: {
        title: "費用の大きいセッション",
        cost: "費用",
        tokens: "トークン",
        runTime: "実行時間",
        startedAt: "開始日",
        atLeast: (cost) => `${cost}以上`,
        hiddenAgent: "表示できないエージェント",
        empty: "表示するセッションはありません。",
        note: "まだ数えられていない費用があれば「以上」と表示します。",
      },
      sessionLimits: {
        title: "1セッションの最大量",
        cost: "費用",
        tokens: "トークン",
        none: "なし",
        note: "費用かトークンを使い切ると、そのセッションにはそれ以上任せられません。新しいセッションで続けます。この値はオーナーが決めます。",
      },
      seatTime: {
        level: "実行の分離レベル",
        team: "チーム",
        agents: "エージェント",
        time: "利用時間",
        levels: { reduced: "軽量", standard: "標準", highest: "専用VM" },
        agentCount: (count) => `${count}件`,
        hours: (hours) => `${hours}時間`,
        empty: "この期間に枠を使ったセッションはありません。",
        note: "整理されたセッションの席は含まれません。",
      },
    },
  };
