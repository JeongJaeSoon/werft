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
    /** Calls on models an admin set to cost nothing. */
    readonly zeroed: (calls: string) => string;
    readonly zeroedNote: (tokens: string) => string;
    readonly modelCalls: (model: string, calls: string) => string;
    readonly moreModels: (count: number) => string;
    readonly models: string;
    /** What the counts leave out. */
    readonly note: string;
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
    readonly byLevel: string;
    readonly byTeam: string;
    readonly level: string;
    readonly team: string;
    readonly agents: string;
    readonly time: string;
    readonly levels: Readonly<Record<SecurityLevel, string>>;
    readonly agentCount: (count: string) => string;
    readonly hours: (hours: string) => string;
    readonly share: (name: string) => string;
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
        unpricedNote:
          "이 호출은 비용에 들어가지 않았습니다. 단가를 넣으면 다음부터 셉니다.",
        zeroed: (calls) => `어드민이 $0으로 바꾼 모델 호출 ${calls}건`,
        zeroedNote: (tokens) =>
          `토큰 ${tokens}. 청구된 비용에는 들어가지 않고, 예산에서는 정가로 환산해 뺍니다.`,
        modelCalls: (model, calls) => `${model} ${calls}건`,
        moreModels: (count) => `외 ${count}개`,
        models: "AI 모델",
        note: "세션에서 부른 호출만 셉니다. 대화 호출은 들어가지 않습니다.",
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
        note: "이 기간에 시작한 세션의 비용을 처음부터 지금까지 셉니다. 비용이 아직 보고되지 않은 작업이나 단가가 없는 모델 호출이 있으면 '이상'으로 적습니다.",
      },
      sessionLimits: {
        title: "세션 하나의 최대치",
        cost: "비용",
        tokens: "토큰",
        none: "없음",
        note: "비용이나 토큰을 다 쓰면 그 세션에는 더 맡길 수 없습니다. 새 세션으로 이어 갑니다. 이 값은 어드민이 정합니다.",
      },
      seatTime: {
        byLevel: "실행 격리 수준별 자리 시간",
        byTeam: "팀별 자리 시간",
        level: "실행 격리 수준",
        team: "팀",
        agents: "에이전트",
        time: "자리 시간",
        levels: { reduced: "가벼움", standard: "표준", highest: "전용 VM" },
        agentCount: (count) => `${count}개`,
        hours: (hours) => `${hours}시간`,
        share: (name) => `${name} 자리 시간 비율`,
        empty: "이 기간에 자리를 쓴 세션이 없습니다.",
        note: "자리 하나를 1시간 쓰면 1시간으로 셉니다. 자리 시간은 예산에서 빼지 않습니다. 정리된 세션의 자리는 빠지므로, 정리 기간보다 긴 기간에는 실제보다 적게 나옵니다.",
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
        unpricedNote:
          "They are not in the cost. Add a price and calls count from then on.",
        zeroed: (calls) =>
          calls === "1"
            ? "1 call on a model an admin set to $0"
            : `${calls} calls on models an admin set to $0`,
        zeroedNote: (tokens) =>
          `${tokens} tokens. Not in the billed cost. Budgets count them at list price.`,
        modelCalls: (model, calls) => `${model} ${calls}`,
        moreModels: (count) => `and ${count} more`,
        models: "AI models",
        note: "Counts the calls sessions made. Conversation calls are not included.",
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
        note: 'Sessions started in this period, each with its cost from its start to now. "At least" marks a session with work whose cost is not reported yet, or with calls on a model without a price.',
      },
      sessionLimits: {
        title: "Most one session may use",
        cost: "Cost",
        tokens: "Tokens",
        none: "None",
        note: "Once the cost or the tokens are used up, that session takes no more work. Go on in a new one. An admin sets these values.",
      },
      seatTime: {
        byLevel: "Seat hours by execution isolation level",
        byTeam: "Seat hours by team",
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
        share: (name) => `${name} share of seat hours`,
        empty: "No session held a seat in this period.",
        note: "One seat used for an hour counts as one seat hour. Budgets are unaffected. Seats of cleaned-up sessions are gone, so a period longer than the cleanup period reads lower than what was used.",
      },
    },
    ja: {
      review: {
        title: "確認したい点",
        found: (count) => `${count}件`,
        none: "この期間に確認する点はありません。",
        unpriced: (calls) => `単価のないモデルの呼び出し${calls}件`,
        unpricedNote:
          "これらは費用に含まれていません。単価を設定すると以降は集計されます。",
        zeroed: (calls) => `管理者が$0にしたモデルの呼び出し${calls}件`,
        zeroedNote: (tokens) =>
          `${tokens}トークン。請求された費用には含まれず、予算からは定価に換算して差し引きます。`,
        modelCalls: (model, calls) => `${model} ${calls}件`,
        moreModels: (count) => `他${count}個`,
        models: "AI モデル",
        note: "セッションが行った呼び出しだけを数えます。会話の呼び出しは含まれません。",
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
        note: "この期間に開始したセッションの費用を、開始から現在まで数えます。費用がまだ報告されていない作業や単価のないモデルの呼び出しがあれば「以上」と表示します。",
      },
      sessionLimits: {
        title: "1セッションの最大量",
        cost: "費用",
        tokens: "トークン",
        none: "なし",
        note: "費用かトークンを使い切ると、そのセッションにはそれ以上任せられません。新しいセッションで続けます。この値は管理者が決めます。",
      },
      seatTime: {
        byLevel: "実行の分離レベル別の利用時間",
        byTeam: "チーム別の利用時間",
        level: "実行の分離レベル",
        team: "チーム",
        agents: "エージェント",
        time: "利用時間",
        levels: { reduced: "軽量", standard: "標準", highest: "専用VM" },
        agentCount: (count) => `${count}件`,
        hours: (hours) => `${hours}時間`,
        share: (name) => `${name} の利用時間の割合`,
        empty: "この期間に枠を使ったセッションはありません。",
        note: "1席を1時間使うと1時間です。予算からは引きません。整理されたセッションの席は含まれないため、整理期間より長い期間では実際より少なく表示されます。",
      },
    },
  };
