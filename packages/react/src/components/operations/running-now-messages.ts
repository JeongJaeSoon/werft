import type { ExecutionSeatsBasis } from "@werft-ai/contracts";

import type { Locale } from "../../messages/index.ts";

/** The words of the cards beside the seats chart: what runs and waits now. */
export interface RunningNowMessages {
  readonly line: {
    readonly title: string;
    readonly longest: string;
    readonly wait: string;
    readonly ended: string;
    readonly basis: string;
    readonly count: (count: string) => string;
    readonly none: string;
    readonly longestAt: (count: string, at: string) => string;
    /** 95% of the turns started within `wait` of joining the line. */
    readonly startedWithin: (wait: string) => string;
    /** No turn left the line in the last hour. */
    readonly noneStarted: string;
    readonly unrecorded: string;
    readonly basisOf: Readonly<Record<ExecutionSeatsBasis, string>>;
    /** The wait and the work ended are of the last hour, whatever the chart's span. */
    readonly hour: string;
    readonly note: string;
    readonly rules: string;
  };
  readonly seats: {
    readonly title: string;
    readonly session: string;
    readonly agent: string;
    readonly startedBy: string;
    readonly heldFor: string;
    readonly status: string;
    /** In place of a person: a routine or the agent on its own started it. */
    readonly byAgent: string;
    readonly noAgent: string;
    readonly empty: string;
    /** Always shown, whether or not a session was left out. */
    readonly note: string;
  };
  readonly storage: {
    readonly title: string;
    readonly input: string;
    readonly inputMeter: string;
    readonly outputs: string;
    /** Outputs counted from a point on: the true size may be larger. */
    readonly atLeast: (size: string) => string;
  };
  readonly agents: {
    readonly title: string;
    readonly agent: string;
    readonly running: string;
    readonly waiting: string;
    readonly idle: string;
    readonly inLine: string;
    readonly seatLine: (oldest: string) => string;
    readonly modelLine: (oldest: string) => string;
    readonly noAgent: string;
    /** A count an older server does not send. */
    readonly unknown: string;
    readonly empty: string;
    /** `empty` of an older server, which lists the waiting agents alone. */
    readonly emptyLine: string;
    readonly note: string;
  };
}

export const RUNNING_NOW_MESSAGES: Readonly<
  Record<Locale, RunningNowMessages>
> = {
  ko: {
    line: {
      title: "줄",
      longest: "가장 길었던 줄",
      wait: "줄에서 기다린 시간",
      ended: "끝난 일",
      basis: "자리 수의 바탕",
      count: (count) => `${count}개`,
      none: "없음",
      longestAt: (count, at) => `${count}개 · ${at}`,
      startedWithin: (wait) => `95%가 ${wait} 안에 시작`,
      noneStarted: "시작한 일 없음",
      unrecorded: "기록 없음",
      basisOf: {
        computed: "서버 메모리로 계산",
        configured: "운영자가 정한 값",
        default: "기본값",
      },
      hour: "기다린 시간과 끝난 일은 지난 1시간의 값입니다.",
      note: "사람이 답을 기다리는 일이 먼저 자리를 받습니다.",
      rules: "먼저 내주는 기준 보기",
    },
    seats: {
      title: "지금 자리를 쓰는 세션",
      session: "제목",
      agent: "에이전트",
      startedBy: "요청자",
      heldFor: "자리를 쓴 시간",
      status: "상태",
      byAgent: "에이전트 스스로",
      noAgent: "에이전트 없음",
      empty: "보여 줄 세션이 없습니다.",
      note: "볼 수 없는 세션은 나오지 않습니다.",
    },
    storage: {
      title: "보관 용량",
      input: "입력 보관",
      inputMeter: "입력 보관 사용률",
      outputs: "결과물",
      atLeast: (size) => `${size} 이상`,
    },
    agents: {
      title: "에이전트별 지금",
      agent: "에이전트",
      running: "진행 중",
      waiting: "답변 대기",
      idle: "쉬는 중",
      inLine: "줄 섬",
      seatLine: (oldest) => `실행 자리 · 가장 오래 ${oldest}`,
      modelLine: (oldest) => `모델 호출 · 가장 오래 ${oldest}`,
      noAgent: "에이전트 없음",
      unknown: "모름",
      empty: "지금 일하거나 기다리는 에이전트가 없습니다.",
      emptyLine: "지금 줄 선 에이전트가 없습니다.",
      note: "지금 이 순간의 수입니다. 모두 더하면 맨 위의 숫자와 같습니다.",
    },
  },
  en: {
    line: {
      title: "The line",
      longest: "Longest line",
      wait: "Wait in line",
      ended: "Work ended",
      basis: "Seat count from",
      count: (count) => count,
      none: "None",
      longestAt: (count, at) => `${count} · ${at}`,
      startedWithin: (wait) => `95% start within ${wait}`,
      noneStarted: "Nothing started",
      unrecorded: "Not recorded",
      basisOf: {
        computed: "Server memory",
        configured: "The operator's setting",
        default: "The default",
      },
      hour: "The wait and the work ended are of the last hour.",
      note: "Work a person is waiting on gets a seat first.",
      rules: "See what gets a seat first",
    },
    seats: {
      title: "Sessions holding a seat now",
      session: "Title",
      agent: "Agent",
      startedBy: "Requested by",
      heldFor: "Seat held for",
      status: "Status",
      byAgent: "The agent itself",
      noAgent: "No agent",
      empty: "No sessions to show.",
      note: "Sessions you cannot view are not listed.",
    },
    storage: {
      title: "Storage",
      input: "Stored input",
      inputMeter: "Stored input used",
      outputs: "Outputs",
      atLeast: (size) => `At least ${size}`,
    },
    agents: {
      title: "Now, by agent",
      agent: "Agent",
      running: "In progress",
      waiting: "Waiting for an answer",
      idle: "Idle",
      inLine: "In line",
      seatLine: (oldest) => `for a seat · longest ${oldest}`,
      modelLine: (oldest) => `model calls · longest ${oldest}`,
      noAgent: "No agent",
      unknown: "Unknown",
      empty: "No agent is working or waiting now.",
      emptyLine: "No agent is in line now.",
      note: "Counts at this moment. They add up to the figures at the top.",
    },
  },
  ja: {
    line: {
      title: "待機列",
      longest: "最長の待機列",
      wait: "待機時間",
      ended: "終了した作業",
      basis: "枠数の根拠",
      count: (count) => `${count}件`,
      none: "なし",
      longestAt: (count, at) => `${count}件 · ${at}`,
      startedWithin: (wait) => `95%が${wait}以内に開始`,
      noneStarted: "開始した作業なし",
      unrecorded: "記録なし",
      basisOf: {
        computed: "サーバーのメモリから算出",
        configured: "運用者が決めた値",
        default: "既定値",
      },
      hour: "待機時間と終了した作業は直近1時間の値です。",
      note: "人が回答を待っている作業が先に枠を受け取ります。",
      rules: "優先基準を見る",
    },
    seats: {
      title: "現在枠を使用中のセッション",
      session: "タイトル",
      agent: "エージェント",
      startedBy: "依頼者",
      heldFor: "枠の使用時間",
      status: "状態",
      byAgent: "エージェント自身",
      noAgent: "エージェントなし",
      empty: "表示するセッションはありません。",
      note: "閲覧できないセッションは表示されません。",
    },
    storage: {
      title: "保存容量",
      input: "入力の保存",
      inputMeter: "入力の保存の使用率",
      outputs: "成果物",
      atLeast: (size) => `${size}以上`,
    },
    agents: {
      title: "エージェント別の現在",
      agent: "エージェント",
      running: "進行中",
      waiting: "回答待ち",
      idle: "入力待ち",
      inLine: "待機中",
      seatLine: (oldest) => `実行枠 · 最長 ${oldest}`,
      modelLine: (oldest) => `モデル呼び出し · 最長 ${oldest}`,
      noAgent: "エージェントなし",
      unknown: "不明",
      empty: "現在動いている、または待機中のエージェントはありません。",
      emptyLine: "現在列に並んでいるエージェントはありません。",
      note: "現時点の数です。合計は一番上の数字と同じです。",
    },
  },
};
