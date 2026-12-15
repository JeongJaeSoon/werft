import type { Locale } from "../../messages/index.ts";

export interface QueueAgentsMessages {
  readonly title: string;
  readonly description: string;
  readonly agent: string;
  readonly waiting: string;
  readonly oldestWait: string;
  /** The row of the sessions no agent runs. */
  readonly noAgent: string;
  readonly empty: string;
}

export const QUEUE_AGENTS_MESSAGES: Readonly<
  Record<Locale, QueueAgentsMessages>
> = {
  ko: {
    title: "에이전트별 실행 대기 · 지금",
    description:
      "지금 슬롯을 기다리는 세션을 에이전트별로 셉니다. 가장 오래 기다린 에이전트가 맨 위입니다.",
    agent: "에이전트",
    waiting: "슬롯을 기다리는 세션",
    oldestWait: "가장 오래 기다린 시간",
    noAgent: "에이전트 없음",
    empty: "지금 슬롯을 기다리는 세션이 없습니다.",
  },
  en: {
    title: "Execution wait by agent · now",
    description:
      "Sessions waiting for a slot now, counted by agent. The agent that has waited longest is at the top.",
    agent: "Agent",
    waiting: "Sessions waiting for a slot",
    oldestWait: "Longest wait",
    noAgent: "No agent",
    empty: "No session is waiting for a slot now.",
  },
  ja: {
    title: "エージェント別の実行待ち · 現在",
    description:
      "現在スロットを待つセッションをエージェント別に数えます。最も長く待っているエージェントが一番上です。",
    agent: "エージェント",
    waiting: "スロットを待つセッション",
    oldestWait: "最長の待ち時間",
    noAgent: "エージェントなし",
    empty: "現在スロットを待つセッションはありません。",
  },
};
