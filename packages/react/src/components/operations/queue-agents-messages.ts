import type { Locale } from "../../messages/index.ts";

export interface QueueAgentsMessages {
  readonly title: string;
  readonly description: string;
  readonly agent: string;
  readonly waiting: string;
  readonly oldestWait: string;
  readonly modelWaiting: string;
  readonly modelOldestWait: string;
  /** In place of a wait where nothing waits in that line. */
  readonly none: string;
  /** The row of what no agent runs. */
  readonly noAgent: string;
  readonly empty: string;
}

export const QUEUE_AGENTS_MESSAGES: Readonly<
  Record<Locale, QueueAgentsMessages>
> = {
  ko: {
    title: "에이전트별 대기 · 지금",
    description:
      "지금 슬롯을 기다리는 세션과 모델 회사의 줄에서 기다리는 모델 호출을 에이전트별로 셉니다. 둘 중 어느 쪽이든 가장 오래 기다린 에이전트가 맨 위입니다.",
    agent: "에이전트",
    waiting: "슬롯을 기다리는 세션",
    oldestWait: "세션 최장 대기",
    modelWaiting: "줄에 선 모델 호출",
    modelOldestWait: "모델 호출 최장 대기",
    none: "없음",
    noAgent: "에이전트 없음",
    empty: "지금 기다리는 세션도 모델 호출도 없습니다.",
  },
  en: {
    title: "Waiting by agent · now",
    description:
      "Sessions waiting for a slot and model calls waiting in a model provider's line now, counted by agent. The agent that has waited longest in either is at the top.",
    agent: "Agent",
    waiting: "Sessions waiting for a slot",
    oldestWait: "Longest session wait",
    modelWaiting: "Model calls in line",
    modelOldestWait: "Longest model call wait",
    none: "None",
    noAgent: "No agent",
    empty: "No session or model call is waiting now.",
  },
  ja: {
    title: "エージェント別の待ち · 現在",
    description:
      "現在スロットを待つセッションと、モデル提供元の列で待つモデル呼び出しをエージェント別に数えます。どちらかで最も長く待っているエージェントが一番上です。",
    agent: "エージェント",
    waiting: "スロットを待つセッション",
    oldestWait: "セッションの最長待ち",
    modelWaiting: "列に並ぶモデル呼び出し",
    modelOldestWait: "モデル呼び出しの最長待ち",
    none: "なし",
    noAgent: "エージェントなし",
    empty: "現在待っているセッションもモデル呼び出しもありません。",
  },
};
