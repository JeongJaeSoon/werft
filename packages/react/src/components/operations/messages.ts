import type { SessionStatus, UsageSeriesUnit } from "@werft-ai/contracts";

import type { Locale } from "../../messages/index.ts";
import type { UsageToolFindingKind } from "./tools.ts";
import {
  USAGE_FILTERS_MESSAGES,
  type UsageFiltersMessages,
} from "./usage-filters-messages.ts";
import {
  USAGE_INITIATOR_SPLIT_MESSAGES,
  type UsageInitiatorSplitMessages,
} from "./usage-initiator-split-messages.ts";
import type { UsageOutcomeKind } from "./usage-outcomes.tsx";
import {
  USAGE_TOOL_CALLS_MESSAGES,
  type UsageToolCallsMessages,
} from "./usage-tool-calls-messages.ts";

export type {
  UsageFiltersMessages,
  UsageInitiatorSplitMessages,
  UsageToolCallsMessages,
};

/*
 * The operations parts' own wording and number formats, one set per locale,
 * so a screen passes data alone. A host replaces any entry through the
 * part's `messages`.
 */

export interface OperationsFormat {
  readonly count: (n: number) => string;
  /** Seconds as hours and minutes: "64시간 3분". */
  readonly duration: (seconds: number) => string;
  /** Milliseconds, seconds under a minute: "3.1초", else as `duration`. */
  readonly elapsed: (ms: number) => string;
  /** a / b as "1.7%". */
  readonly percent: (a: number, b: number) => string;
  /** A `cost_usd` string as "$1,045.48". */
  readonly usd: (amount: string | number) => string;
  /** A token count in the locale's large units: "3,816만", "38.2M". */
  readonly tokens: (n: number) => string;
  /** "2 GB", "512 MB". */
  readonly bytes: (n: number) => string;
  /** The clock time of an instant: "오후 9:40". */
  readonly clock: (iso: string, timeZone?: string) => string;
}

export type OperationsTab = "usage" | "now" | "tools" | "limits";

export interface OperationsHeadMessages {
  readonly title: string;
  readonly description: string;
  readonly tabs: string;
  readonly tab: Readonly<Record<OperationsTab, string>>;
  /** Why a tab that is shown cannot be opened yet. */
  readonly soon: string;
}

export interface UsageKpisMessages {
  readonly sessions: string;
  readonly runTime: string;
  readonly estimated: string;
  readonly costIncomplete: string;
  /** Shown when the period had conversation calls: the cost's two parts. */
  readonly costSplit: (sessions: string, conversations: string) => string;
  /**
   * Shown when sessions of the period called a model nothing prices: the
   * calls and their tokens, which have no amount for the card to hold.
   */
  readonly costUnknown: (calls: string, tokens: string) => string;
  readonly tokens: string;
  readonly loading: string;
}

/**
 * Calls nothing prices have no amount: these name them beside a cost, or in
 * its place when nothing else is counted, so no figure reads as free.
 */
export interface UnknownPriceMessages {
  /** In place of an amount: "금액 미상". */
  readonly noAmount: string;
  /** "단가 미상 3건". */
  readonly calls: (calls: string) => string;
  /** "$1.50 + 단가 미상 3건", as the session's own cost reads. */
  readonly knownAndUnknown: (amount: string, calls: string) => string;
  /** "금액 미상 (단가 미상 3건)". */
  readonly unknown: (calls: string) => string;
  /** The tokens the cost counts, apart from those of unknown price. */
  readonly pricedTokens: (tokens: string) => string;
  readonly unknownTokens: (tokens: string) => string;
}

export interface InstallationLimitsMessages {
  readonly capacity: string;
  readonly capacityNote: string;
  readonly asOf: (at: string) => string;
  readonly slotsInUse: string;
  readonly slotsFree: (free: string) => string;
  readonly slotsMeter: string;
  readonly storage: string;
  readonly storageMeter: string;
  readonly storageNote: string;
  readonly limits: string;
  readonly item: string;
  readonly current: string;
  readonly limit: string;
  readonly note: string;
  readonly perSession: string;
  readonly notSet: string;
  readonly slots: string;
  readonly slotsRowNote: string;
  readonly storageRowNote: string;
  readonly outputs: string;
  readonly outputsRowNote: string;
  /** `usage.outputs.complete` is false: the figure may be short. */
  readonly outputsIncompleteNote: string;
  /** The figure when it may be short: a lower bound. */
  readonly outputsAtLeast: (bytes: string) => string;
  readonly noLimit: string;
  readonly sessionCost: string;
  readonly sessionCostNote: string;
  readonly sessionTokens: string;
  readonly sessionTokensNote: string;
  readonly maxTurn: string;
  readonly maxTurnNote: string;
  readonly loading: string;
  /** `scope="me"`: the limits a member's own sessions run under. */
  readonly memberNote: string;
  readonly memberSlots: string;
  readonly memberSlotsNote: string;
  readonly memberOutputs: string;
  readonly memberOutputsNote: string;
  /** A figure the platform keeps for no member. */
  readonly notMeasured: string;
  /** Read out in place of the "—" of a figure no API gives. */
  readonly noFigure: string;
}

export interface UsageCostTableMessages {
  readonly sessions: string;
  readonly tokens: string;
  readonly cost: string;
  readonly costShare: (name: string) => string;
  /** The row of sessions without an agent. */
  readonly noAgent: string;
  /** The row of cost no metered call explains. */
  readonly noModel: string;
  readonly emptyAgent: string;
  readonly emptyModel: string;
  /** The column of an agent's conversation calls, apart from its sessions. */
  readonly conversation: string;
  readonly judgment: string;
  readonly turn: string;
  readonly summary: string;
  /** Calls from before the class was recorded; shown only when not zero. */
  readonly other: string;
  /** The conversation cost by who started it: a person, or the agent. */
  readonly person: string;
  readonly agent: string;
}

export interface UsageOutcomesMessages {
  readonly title: string;
  readonly description: string;
  readonly outcome: string;
  readonly count: string;
  readonly costEach: string;
  readonly kind: Readonly<Record<UsageOutcomeKind, string>>;
  /** No outcome of any kind in the period. */
  readonly empty: string;
  /**
   * The divided cost: the sessions it covers, their cost, and the cost of
   * the conversation turns that opened them. Says that the PR count and the
   * cost each count preview sessions too, which the session count leaves out.
   */
  readonly basis: (
    sessions: string,
    cost: string,
    conversation: string,
  ) => string;
  /** Appended when a session's or a turn's cost is not reported yet. */
  readonly incomplete: string;
  /**
   * Under the merged pull requests: the files their merges added, modified
   * and removed, and how many merged without that recorded (null for none).
   */
  readonly fileChanges: (
    added: string,
    modified: string,
    removed: string,
    unrecorded: string | null,
  ) => string;
  /** Under the merged pull requests when none had its files recorded. */
  readonly fileChangesNone: string;
}

export interface UsageTokenMixMessages {
  readonly title: string;
  readonly description: (total: string) => string;
  readonly input: string;
  readonly output: string;
  readonly cacheRead: string;
  readonly cacheWrite: string;
  readonly share: (label: string) => string;
  /** "입력 대 출력 2.0 : 1", fresh input over output. */
  readonly ioRatio: (ratio: string) => string;
  readonly write5m: string;
  readonly write1h: string;
  /** A finer kind nested under its own: "그 가운데 5분 캐시". */
  readonly of: (part: string) => string;
  /** That kind's share of its own kind: "캐시 쓰기의 68%". */
  readonly ofKind: (kind: string, percent: string) => string;
}

/**
 * The period-totals card's own words, the mockup's tiles; the rest read
 * `usageKpis`, which the overview's figures share.
 */
export interface UsageTotalsMessages {
  readonly title: string;
  readonly cost: string;
  readonly sessionsNote: string;
  readonly tokensNote: string;
  readonly perSession: string;
  readonly perSessionNote: string;
  readonly cacheHit: string;
  readonly cacheHitNote: string;
  /** Shorter than the overview's: the tile is half a narrow card wide. */
  readonly runTimeNote: string;
  /** Under the cost; as short as the run time note. */
  readonly estimated: string;
}

/** The session, run time and token cards: a total over a daily chart. */
export interface UsageTrendMessages {
  readonly sessions: string;
  readonly runTime: string;
  readonly tokens: string;
  /** The hidden table's date column. */
  readonly day: string;
  /** A y tick of the run time chart: "1.5시간". */
  readonly hours: (hours: string) => string;
  /** The chart's name: what is counted, per which unit, over how many days. */
  readonly chart: (
    title: string,
    days: number,
    unit: UsageSeriesUnit | undefined,
  ) => string;
  /** The hidden table's first column when its rows are weeks. */
  readonly week: string;
  /** The hidden table's column of the days in each week. */
  readonly days: string;
  readonly dayCount: (days: number) => string;
  readonly empty: string;
}

export interface UsageBasisMessages {
  readonly scope: Readonly<Record<"me" | "installation", string>>;
  readonly rule: string;
  /** An instant in UTC as the mockup ends its toolbar: "12월 16일 14:16 기준 · UTC". */
  readonly asOf: (iso: string) => string;
}

/** An instant's UTC month, day and 24-hour clock, each as a number string. */
function utcParts(iso: string) {
  const at = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return {
    at,
    month: at.getUTCMonth() + 1,
    day: at.getUTCDate(),
    clock: `${two(at.getUTCHours())}:${two(at.getUTCMinutes())}`,
  };
}

const EN_MONTH = new Intl.DateTimeFormat("en", {
  month: "short",
  timeZone: "UTC",
});

export interface SessionCountsMessages {
  readonly status: (status: SessionStatus) => string;
  readonly slots: string;
  readonly slotsUsed: (
    used: string,
    limit: string,
  ) => readonly [string, string];
  readonly slotsMeter: string;
  /** Sessions in line for a slot, and of them those that gave one back. */
  readonly slotsLine: (inLine: string, afterReturn: string) => string;
}

export interface FindingsMessages {
  readonly most_time: string;
  readonly fails_often: string;
  readonly slowest: string;
  /** The figure that made the tool stand out, in words. */
  readonly detail: Readonly<
    Record<UsageToolFindingKind, (figure: string) => string>
  >;
  /** In place of a tool's name when none stands out. */
  readonly none: string;
}

export interface ToolTableMessages {
  readonly title: string;
  readonly name: string;
  readonly calls: string;
  readonly failed: string;
  readonly failureRate: string;
  readonly median: string;
  readonly max: string;
  readonly total: string;
  readonly about: string;
  readonly note: string;
  readonly empty: string;
  readonly noMatch: string;
}

export interface ToolsSummaryMessages {
  /** The parts of "… <b>1,840번</b> … <b>4시간</b> … <bad>21번 실패</bad> …". */
  readonly sentence: (parts: {
    readonly period: string;
    readonly calls: string;
    readonly time: string;
    readonly failed: string;
    readonly rate: string;
  }) => readonly (
    | string
    | { readonly strong: string }
    | { readonly danger: string }
  )[];
}

export interface ToolCallsMessages {
  readonly note: string;
  readonly outcome: {
    readonly ok: string;
    readonly failed: string;
    readonly unknown: string;
  };
  readonly none: string;
  readonly empty: string;
  /** No call to show when only the failed ones were asked for. */
  readonly noFailed: string;
}

export type ToolSort = "calls" | "failed" | "time" | "slow";

export interface ToolsFilterMessages {
  readonly sort: string;
  readonly by: Readonly<Record<ToolSort, string>>;
  readonly search: string;
  readonly agent: string;
  readonly allAgents: string;
  readonly unlistedAgent: string;
}

export type ToolCallSort = "recent" | "slowest";
/** Which of a tool's calls are listed: the failed ones, or all of them. */
export type ToolCallPick = "failed" | "all";

export interface ToolDetailMessages {
  readonly calls: string;
  readonly total: string;
  readonly median: string;
  readonly max: string;
  readonly failed: string;
  readonly callsValue: (calls: string) => string;
  readonly failedValue: (failed: string, rate: string) => string;
  readonly perDay: string;
  readonly perDayNote: (days: number) => string;
  readonly perDayChart: (parts: {
    readonly name: string;
    readonly days: number;
    readonly total: string;
    readonly peakDay: string;
    readonly peak: string;
  }) => string;
  readonly recent: string;
  readonly callSort: string;
  readonly callSortBy: Readonly<Record<ToolCallSort, string>>;
  readonly callPick: string;
  readonly callPicks: Readonly<Record<ToolCallPick, string>>;
}

export interface OperationsMessages {
  readonly format: OperationsFormat;
  readonly unknownPrice: UnknownPriceMessages;
  readonly sessionCounts: SessionCountsMessages;
  readonly findings: FindingsMessages;
  readonly toolTable: ToolTableMessages;
  readonly toolsSummary: ToolsSummaryMessages;
  readonly toolCalls: ToolCallsMessages;
  readonly toolsFilter: ToolsFilterMessages;
  readonly toolDetail: ToolDetailMessages;
  readonly head: OperationsHeadMessages;
  readonly usageFilters: UsageFiltersMessages;
  readonly usageKpis: UsageKpisMessages;
  readonly installationLimits: InstallationLimitsMessages;
  readonly usageCostTable: UsageCostTableMessages;
  readonly usageInitiatorSplit: UsageInitiatorSplitMessages;
  readonly usageOutcomes: UsageOutcomesMessages;
  readonly usageTokenMix: UsageTokenMixMessages;
  readonly usageTotals: UsageTotalsMessages;
  readonly usageTrend: UsageTrendMessages;
  readonly usageToolCalls: UsageToolCallsMessages;
  readonly usageBasis: UsageBasisMessages;
}

function format(
  locale: Locale,
  hours: (h: number, m: number) => string,
  minutes: (m: number) => string,
  seconds: (s: string) => string,
  units?: readonly [string, string],
): OperationsFormat {
  const nf = new Intl.NumberFormat(locale === "ko" ? "ko-KR" : locale);
  const compact = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const duration = (s: number) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h ? hours(h, m) : minutes(m);
  };
  return {
    count: (n) => nf.format(n),
    duration,
    elapsed: (ms) =>
      ms >= 60000 ? duration(ms / 1000) : seconds((ms / 1000).toFixed(1)),
    percent: (a, b) => `${(b ? (100 * a) / b : 0).toFixed(1)}%`,
    // An api from before a figure existed answers without it: no "$NaN".
    usd: (amount) =>
      amount == null || !Number.isFinite(Number(amount))
        ? "—"
        : Number(amount) > 0 && Number(amount) < 0.005
          ? "<$0.01"
          : `$${Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    tokens: (n) =>
      !units
        ? n >= 1e4
          ? compact.format(n)
          : nf.format(n)
        : n >= 1e8
          ? `${(n / 1e8).toFixed(1)}${units[0]}`
          : n >= 1e4
            ? `${nf.format(Math.round(n / 1e4))}${units[1]}`
            : nf.format(n),
    bytes: (n) =>
      n >= 1073741824
        ? `${(n / 1073741824).toFixed(1).replace(/\.0$/, "")} GB`
        : `${Math.round(n / 1048576)} MB`,
    clock: (iso, timeZone) =>
      new Intl.DateTimeFormat(locale, {
        hour: "numeric",
        minute: "2-digit",
        timeZone,
      })
        .format(new Date(iso))
        // ICU puts a narrow no-break space before "PM" and after "오후".
        .replace(/ /g, " "),
  };
}

const STATUS_KO: Record<SessionStatus, string> = {
  queued: "대기 중",
  running: "진행 중",
  needs_input: "답변 대기",
  idle: "쉬는 중",
  failed: "실패",
  stopped: "멈춤",
};
const STATUS_JA: Record<SessionStatus, string> = {
  queued: "待機中",
  running: "進行中",
  needs_input: "回答待ち",
  idle: "入力待ち",
  failed: "失敗",
  stopped: "停止",
};
const STATUS_EN: Record<SessionStatus, string> = {
  queued: "Queued",
  running: "In progress",
  needs_input: "Waiting for an answer",
  idle: "Idle",
  failed: "Failed",
  stopped: "Stopped",
};

export const OPERATIONS_MESSAGES: Readonly<Record<Locale, OperationsMessages>> =
  {
    ko: {
      format: format(
        "ko",
        (h, m) => `${h}시간 ${m}분`,
        (m) => `${m}분`,
        (s) => `${s}초`,
        ["억", "만"],
      ),
      unknownPrice: {
        noAmount: "금액 미상",
        calls: (calls) => `단가 미상 ${calls}건`,
        knownAndUnknown: (amount, calls) => `${amount} + 단가 미상 ${calls}건`,
        unknown: (calls) => `금액 미상 (단가 미상 ${calls}건)`,
        pricedTokens: (tokens) => `비용을 센 호출의 토큰 ${tokens}`,
        unknownTokens: (tokens) => `단가 미상 호출의 토큰 ${tokens}`,
      },
      sessionCounts: {
        status: (status) => STATUS_KO[status],
        slots: "동시 실행 슬롯 · 설치 전체",
        slotsUsed: (used, limit) => [used, ` / ${limit} 사용`],
        slotsMeter: "동시 실행 슬롯 사용률, 설치 전체",
        slotsLine: (inLine, afterReturn) =>
          `슬롯을 기다리는 세션 ${inLine} · 그중 슬롯을 넘겨주고 다시 기다리는 세션 ${afterReturn}`,
      },
      findings: {
        most_time: "시간을 가장 많이 쓴 도구",
        fails_often: "자주 실패하는 도구",
        slowest: "가장 느린 도구",
        detail: {
          most_time: (total) => `합친 시간 ${total}`,
          fails_often: (rate) => `실패율 ${rate}`,
          slowest: (median) => `중앙값 ${median}`,
        },
        none: "없음",
      },
      toolTable: {
        title: "도구별",
        name: "도구",
        calls: "호출",
        failed: "실패",
        failureRate: "실패율",
        median: "중앙값",
        max: "최대",
        total: "합친 시간",
        about: "소개",
        note: "걸린 시간은 중앙값과 최대값입니다. 결과가 아직 없는 호출은 호출 수에만 셉니다. 이름을 누르면 실패한 호출과 그 세션이 나옵니다.",
        empty: "이 기간에 불린 도구가 없습니다.",
        noMatch: "조건에 맞는 도구가 없습니다.",
      },
      toolsSummary: {
        sentence: ({ period, calls, time, failed, rate }) => [
          `${period} 동안 에이전트가 도구를 `,
          { strong: `${calls}번` },
          // "동안" reads the same after "2.8초" and "3시간 42분"; 을/를 does not.
          " 불렀고 모두 ",
          { strong: time },
          " 동안 실행했습니다. ",
          { danger: `${failed}번 실패` },
          `했습니다 (${rate}).`,
        ],
      },
      toolCalls: {
        note: "볼 수 없는 세션의 호출도 합계에 들어 있습니다.",
        outcome: { ok: "완료", failed: "실패", unknown: "결과 모름" },
        none: "—",
        empty: "이 기간에 볼 수 있는 호출이 없습니다.",
        noFailed: "이 기간에 볼 수 있는 실패한 호출이 없습니다.",
      },
      toolsFilter: {
        sort: "정렬",
        by: {
          calls: "호출이 많은 순",
          failed: "실패율이 높은 순",
          time: "합친 시간이 긴 순",
          slow: "느린 순",
        },
        search: "도구 이름으로 찾기",
        agent: "에이전트",
        allAgents: "모든 에이전트",
        unlistedAgent: "목록에 없는 에이전트",
      },
      toolDetail: {
        calls: "호출",
        total: "합친 시간",
        median: "중앙값",
        max: "최대",
        failed: "실패",
        callsValue: (calls) => `${calls}번`,
        failedValue: (failed, rate) => `${failed}번 (${rate})`,
        perDay: "일자별 호출",
        perDayNote: (days) => `최근 ${days}일`,
        perDayChart: ({ name, days, total, peakDay, peak }) =>
          `${name} 일자별 호출, 최근 ${days}일, 합계 ${total}번, 가장 많은 날 ${peakDay} ${peak}번`,
        recent: "최근 호출",
        callSort: "호출 정렬",
        callSortBy: { recent: "최근", slowest: "느린 순" },
        callPick: "보일 호출",
        callPicks: { failed: "실패만", all: "전체" },
      },
      head: {
        title: "사용량",
        description:
          "에이전트가 얼마나 돌고, 얼마를 쓰고, 어디서 기다리는지 봅니다.",
        tabs: "사용량 탭",
        tab: {
          usage: "비용",
          now: "지금 도는 것",
          tools: "도구 활동",
          limits: "에이전트 예산",
        },
        soon: "아직 준비 중인 화면입니다.",
      },
      usageFilters: USAGE_FILTERS_MESSAGES.ko,
      usageKpis: {
        sessions: "세션",
        runTime: "실행 시간",
        estimated: "추정",
        costIncomplete:
          "진행 중이거나 비용을 보고하지 않은 턴이 있어 실제보다 적을 수 있음",
        costSplit: (sessions, conversations) =>
          `세션 ${sessions} · 대화 ${conversations}`,
        costUnknown: (calls, tokens) =>
          `+ 단가 미상 ${calls}건 · 토큰 ${tokens}. 금액을 알 수 없어 비용에 들어 있지 않습니다`,
        tokens: "토큰",
        loading: "사용량을 읽는 중",
      },
      installationLimits: {
        capacity: "실행 용량",
        capacityNote: "설치 전체에 적용됩니다",
        asOf: (at) => `${at} 기준`,
        slotsInUse: "사용 중인 슬롯",
        slotsFree: (free) => `빈 슬롯 ${free}개`,
        slotsMeter: "슬롯 사용률",
        storage: "입력 보관",
        storageMeter: "입력 보관 사용률",
        storageNote: "입력 메시지만 셉니다",
        limits: "한도",
        item: "항목",
        current: "현재",
        limit: "한도",
        note: "설명",
        perSession: "세션마다 셉니다",
        notSet: "설정 안 됨",
        slots: "동시 실행 슬롯",
        slotsRowNote: "설치 설정의 상한. 빈 슬롯이 없으면 세션이 대기합니다",
        storageRowNote:
          "세션에 보낸 입력 메시지만 셉니다. 성과물은 따로 셉니다",
        outputs: "성과물 저장",
        outputsRowNote:
          "세션 성과물이 차지한 용량. 보여 주기만 하고 막지 않습니다",
        outputsIncompleteNote:
          "성과물을 세기 전 체크포인트가 남아 있어 실제보다 적을 수 있습니다",
        outputsAtLeast: (bytes) => `${bytes} 이상`,
        noLimit: "한도 없음",
        sessionCost: "세션 비용",
        sessionCostNote: "추정 비용이 넘은 세션은 새 턴을 시작하지 않습니다",
        sessionTokens: "세션 토큰",
        sessionTokensNote: "토큰이 넘은 세션은 새 턴을 시작하지 않습니다",
        maxTurn: "턴 시간",
        maxTurnNote: "턴 하나가 돌 수 있는 시간",
        loading: "한도를 읽는 중",
        memberNote: "내 세션에 적용됩니다",
        memberSlots: "구성원당 동시 실행 슬롯",
        memberSlotsNote:
          "구성원별 상한은 없습니다. 설치 전체의 슬롯을 함께 씁니다",
        memberOutputs: "구성원당 성과물 저장",
        memberOutputsNote: "구성원별 성과물 용량은 세지 않습니다",
        notMeasured: "미계측",
        noFigure: "제공 안 됨",
      },
      usageCostTable: {
        sessions: "세션",
        tokens: "토큰",
        cost: "비용",
        costShare: (name) => `${name} 비용 비율`,
        noAgent: "에이전트 없음",
        noModel: "호출 기록이 없는 비용",
        emptyAgent: "이 기간에 비용을 쓴 에이전트가 없습니다.",
        emptyModel: "이 기간에 비용을 쓴 모델이 없습니다.",
        conversation: "대화",
        judgment: "판단",
        turn: "대화 턴",
        summary: "요약",
        other: "기타",
        person: "사람",
        agent: "에이전트",
      },
      usageInitiatorSplit: USAGE_INITIATOR_SPLIT_MESSAGES.ko,
      usageOutcomes: {
        title: "성과당 비용",
        description:
          "이 기간에 시작한 작업 세션의 비용에 그 세션을 연 대화 비용을 더해, 그 세션들이 낸 성과 수로 나눕니다",
        outcome: "성과",
        count: "수",
        costEach: "하나당 비용",
        kind: { merged_pr: "병합된 PR" },
        empty: "이 기간에 시작한 세션이 병합한 PR이 없습니다.",
        basis: (sessions, cost, conversation) =>
          `나눈 비용은 작업 세션 ${sessions}개 ${cost}, 그 세션을 연 대화 ${conversation}입니다. 병합된 PR 수와 하나당 비용에는 미리보기 세션이 들어가고, 세션 수에는 들어가지 않습니다.`,
        incomplete: "보고 안 된 비용이 있어 실제 비용은 더 많을 수 있습니다.",
        fileChanges: (added, modified, removed, unrecorded) =>
          `파일 추가 ${added} · 수정 ${modified} · 삭제 ${removed}${unrecorded === null ? "" : ` · 기록 없음 ${unrecorded}건`}`,
        fileChangesNone: "변경 종류 기록 없음",
      },
      usageTokenMix: {
        title: "토큰 구성과 캐시",
        description: (total) =>
          `모든 호출의 토큰 ${total}을 종류별로 나눴습니다`,
        input: "입력",
        output: "출력",
        cacheRead: "캐시 읽기",
        cacheWrite: "캐시 쓰기",
        share: (label) => `${label} 토큰 비율`,
        ioRatio: (ratio) => `입력 대 출력 ${ratio} : 1`,
        write5m: "5분 캐시",
        write1h: "1시간 캐시",
        of: (part) => `그 가운데 ${part}`,
        ofKind: (kind, percent) => `${kind}의 ${percent}`,
      },
      usageTotals: {
        title: "기간 합계",
        cost: "비용",
        sessionsNote: "이 기간에 시작한 것",
        tokensNote: "모든 호출의 토큰",
        perSession: "세션당 비용",
        perSessionNote: "세션 비용 ÷ 세션 수",
        cacheHit: "캐시 적중률",
        cacheHitNote: "캐시에서 읽은 입력",
        runTimeNote: "답을 기다린 시간 포함",
        estimated: "추정",
      },
      usageTrend: {
        sessions: "세션 수",
        runTime: "실행 시간",
        tokens: "토큰",
        day: "날짜",
        hours: (hours) => `${hours}시간`,
        chart: (title, days, unit) =>
          `${unit === "week" ? "주별" : unit === "hour" ? "시간별" : "일자별"} ${title}, ${days}일`,
        week: "기간",
        days: "일수",
        dayCount: (days) => `${days}일`,
        empty: "이 기간의 기록이 없습니다.",
      },
      usageToolCalls: USAGE_TOOL_CALLS_MESSAGES.ko,
      usageBasis: {
        scope: { me: "내 사용량", installation: "설치 전체" },
        rule: "세션의 비용·토큰·실행 시간은 세션을 시작한 날에, 대화 비용은 호출한 날에 붙습니다",
        asOf: (iso) => {
          const { month, day, clock } = utcParts(iso);
          return `${month}월 ${day}일 ${clock} 기준 · UTC`;
        },
      },
    },
    ja: {
      format: format(
        "ja",
        (h, m) => `${h}時間${m}分`,
        (m) => `${m}分`,
        (s) => `${s}秒`,
        ["億", "万"],
      ),
      unknownPrice: {
        noAmount: "金額不明",
        calls: (calls) => `単価不明 ${calls}件`,
        knownAndUnknown: (amount, calls) => `${amount} + 単価不明 ${calls}件`,
        unknown: (calls) => `金額不明（単価不明 ${calls}件）`,
        pricedTokens: (tokens) => `コストを数えた呼び出しのトークン ${tokens}`,
        unknownTokens: (tokens) => `単価不明の呼び出しのトークン ${tokens}`,
      },
      sessionCounts: {
        status: (status) => STATUS_JA[status],
        slots: "同時実行スロット · インストール全体",
        slotsUsed: (used, limit) => [used, ` / ${limit} 使用中`],
        slotsMeter: "同時実行スロット使用率、インストール全体",
        slotsLine: (inLine, afterReturn) =>
          `スロットを待つセッション ${inLine} · うちスロットを譲って再び待つセッション ${afterReturn}`,
      },
      findings: {
        most_time: "最も時間を使ったツール",
        fails_often: "失敗が多いツール",
        slowest: "最も遅いツール",
        detail: {
          most_time: (total) => `合計時間 ${total}`,
          fails_often: (rate) => `失敗率 ${rate}`,
          slowest: (median) => `中央値 ${median}`,
        },
        none: "なし",
      },
      toolTable: {
        title: "ツール別",
        name: "ツール",
        calls: "呼び出し",
        failed: "失敗",
        failureRate: "失敗率",
        median: "中央値",
        max: "最大",
        total: "合計時間",
        about: "紹介",
        note: "所要時間は中央値と最大値です。結果がまだない呼び出しは、呼び出し数にのみ数えます。名前を押すと、失敗した呼び出しとそのセッションが表示されます。",
        empty: "この期間に呼ばれたツールはありません。",
        noMatch: "条件に合うツールはありません。",
      },
      toolsSummary: {
        sentence: ({ period, calls, time, failed, rate }) => [
          `${period}、エージェントはツールを`,
          { strong: `${calls}回` },
          "呼び出し、実行に",
          { strong: time },
          "を使いました。",
          { danger: `${failed}回失敗` },
          `しました (${rate})。`,
        ],
      },
      toolCalls: {
        note: "閲覧できないセッションの呼び出しも合計に含まれます。",
        outcome: { ok: "完了", failed: "失敗", unknown: "結果不明" },
        none: "—",
        empty: "この期間に閲覧できる呼び出しはありません。",
        noFailed: "この期間に閲覧できる失敗した呼び出しはありません。",
      },
      toolsFilter: {
        sort: "並べ替え",
        by: {
          calls: "呼び出しが多い順",
          failed: "失敗率が高い順",
          time: "合計時間が長い順",
          slow: "遅い順",
        },
        search: "ツール名で検索",
        agent: "エージェント",
        allAgents: "すべてのエージェント",
        unlistedAgent: "一覧にないエージェント",
      },
      toolDetail: {
        calls: "呼び出し",
        total: "合計時間",
        median: "中央値",
        max: "最大",
        failed: "失敗",
        callsValue: (calls) => `${calls}回`,
        failedValue: (failed, rate) => `${failed}回 (${rate})`,
        perDay: "日別の呼び出し",
        perDayNote: (days) => `直近${days}日`,
        perDayChart: ({ name, days, total, peakDay, peak }) =>
          `${name} の日別の呼び出し、直近${days}日、合計${total}回、最も多い日 ${peakDay} ${peak}回`,
        recent: "最近の呼び出し",
        callSort: "呼び出しの並べ替え",
        callSortBy: { recent: "最近", slowest: "遅い順" },
        callPick: "表示する呼び出し",
        callPicks: { failed: "失敗のみ", all: "すべて" },
      },
      head: {
        title: "利用状況",
        description:
          "エージェントの稼働量、費用、待ちが発生している場所を確認します。",
        tabs: "利用状況のタブ",
        tab: {
          usage: "費用",
          now: "現在の稼働",
          tools: "ツールの利用",
          limits: "エージェントの予算",
        },
        soon: "この画面はまだ準備中です。",
      },
      usageFilters: USAGE_FILTERS_MESSAGES.ja,
      usageKpis: {
        sessions: "セッション",
        runTime: "実行時間",
        estimated: "推定",
        costIncomplete:
          "実行中またはコスト未報告のターンがあるため、実際より少ない可能性があります",
        costSplit: (sessions, conversations) =>
          `セッション ${sessions} · 会話 ${conversations}`,
        costUnknown: (calls, tokens) =>
          `+ 単価不明 ${calls}件 · トークン ${tokens}。金額が分からないため、コストには含まれていません`,
        tokens: "トークン",
        loading: "使用量を読み込み中",
      },
      installationLimits: {
        capacity: "実行容量",
        capacityNote: "インストール全体に適用されます",
        asOf: (at) => `${at} 時点`,
        slotsInUse: "使用中のスロット",
        slotsFree: (free) => `空きスロット ${free}個`,
        slotsMeter: "スロット使用率",
        storage: "入力の保管",
        storageMeter: "入力の保管の使用率",
        storageNote: "入力メッセージのみ数えます",
        limits: "上限",
        item: "項目",
        current: "現在",
        limit: "上限",
        note: "説明",
        perSession: "セッションごとに数えます",
        notSet: "未設定",
        slots: "同時実行スロット",
        slotsRowNote:
          "インストール設定の上限。空きスロットがないとセッションは待機します",
        storageRowNote:
          "セッションに送った入力メッセージのみ数えます。成果物は別に数えます",
        outputs: "成果物の保存",
        outputsRowNote: "セッションの成果物が使う容量。表示のみで制限しません",
        outputsIncompleteNote:
          "成果物を集計する前のチェックポイントが残っているため、実際より少ない場合があります",
        outputsAtLeast: (bytes) => `${bytes} 以上`,
        noLimit: "上限なし",
        sessionCost: "セッションの費用",
        sessionCostNote:
          "推定コストが上限を超えたセッションは、新しいターンを開始しません",
        sessionTokens: "セッションのトークン",
        sessionTokensNote:
          "トークン数が上限を超えたセッションは、新しいターンを開始しません",
        maxTurn: "ターンの時間",
        maxTurnNote: "1つのターンを実行できる時間",
        loading: "上限を読み込み中",
        memberNote: "自分のセッションに適用されます",
        memberSlots: "メンバーあたりの同時実行スロット",
        memberSlotsNote:
          "メンバーごとの上限はありません。インストール全体のスロットを共有します",
        memberOutputs: "メンバーあたりの成果物の保存",
        memberOutputsNote: "メンバーごとの成果物の容量は数えません",
        notMeasured: "未計測",
        noFigure: "提供なし",
      },
      usageCostTable: {
        sessions: "セッション",
        tokens: "トークン",
        cost: "コスト",
        costShare: (name) => `${name} のコスト比率`,
        noAgent: "エージェントなし",
        noModel: "呼び出し記録のないコスト",
        emptyAgent: "この期間にコストを使ったエージェントはありません。",
        emptyModel: "この期間にコストを使ったモデルはありません。",
        conversation: "会話",
        judgment: "判断",
        turn: "会話ターン",
        summary: "要約",
        other: "その他",
        person: "人",
        agent: "エージェント",
      },
      usageInitiatorSplit: USAGE_INITIATOR_SPLIT_MESSAGES.ja,
      usageOutcomes: {
        title: "成果あたりのコスト",
        description:
          "この期間に始まった作業セッションのコストに、それを開いた会話のコストを足し、そのセッションが出した成果の数で割ります",
        outcome: "成果",
        count: "数",
        costEach: "1件あたりのコスト",
        kind: { merged_pr: "マージされたPR" },
        empty: "この期間に始まったセッションからマージされたPRはありません。",
        basis: (sessions, cost, conversation) =>
          `割ったコストは作業セッション${sessions}件の${cost}と、それを開いた会話の${conversation}です。マージされたPRの数と1件あたりのコストにはプレビューのセッションも含まれ、セッション数には含まれません。`,
        incomplete:
          "未報告のコストがあるため、実際のコストはもっと多い可能性があります。",
        fileChanges: (added, modified, removed, unrecorded) =>
          `ファイル 追加 ${added}・変更 ${modified}・削除 ${removed}${unrecorded === null ? "" : `・記録なし ${unrecorded} 件`}`,
        fileChangesNone: "変更の種類は記録なし",
      },
      usageTokenMix: {
        title: "トークン構成とキャッシュ",
        description: (total) =>
          `すべての呼び出しのトークン ${total} を種類別に分けました`,
        input: "入力",
        output: "出力",
        cacheRead: "キャッシュ読み取り",
        cacheWrite: "キャッシュ書き込み",
        share: (label) => `${label} のトークン比率`,
        ioRatio: (ratio) => `入力 対 出力 ${ratio} : 1`,
        write5m: "5分キャッシュ",
        write1h: "1時間キャッシュ",
        of: (part) => `うち ${part}`,
        ofKind: (kind, percent) => `${kind}の${percent}`,
      },
      usageTotals: {
        title: "期間の合計",
        cost: "費用",
        sessionsNote: "この期間に開始",
        tokensNote: "全呼び出しのトークン",
        perSession: "セッションあたりの費用",
        perSessionNote: "費用 ÷ セッション数",
        cacheHit: "キャッシュヒット率",
        cacheHitNote: "キャッシュ済み入力",
        runTimeNote: "回答待ちの時間を含む",
        estimated: "推定",
      },
      usageTrend: {
        sessions: "セッション数",
        runTime: "実行時間",
        tokens: "トークン",
        day: "日付",
        hours: (hours) => `${hours}時間`,
        chart: (title, days, unit) =>
          `${unit === "week" ? "週別" : unit === "hour" ? "時間別" : "日別"}${title}、${days}日`,
        week: "期間",
        days: "日数",
        dayCount: (days) => `${days}日間`,
        empty: "この期間の記録はありません。",
      },
      usageToolCalls: USAGE_TOOL_CALLS_MESSAGES.ja,
      usageBasis: {
        scope: { me: "自分の使用量", installation: "インストール全体" },
        rule: "セッションのコスト・トークン・実行時間はセッションを開始した日に、会話のコストは呼び出した日に計上されます",
        asOf: (iso) => {
          const { month, day, clock } = utcParts(iso);
          return `${month}月${day}日 ${clock} 時点・UTC`;
        },
      },
    },
    en: {
      format: format(
        "en",
        (h, m) => `${h}h ${m}m`,
        (m) => `${m}m`,
        (s) => `${s}s`,
      ),
      unknownPrice: {
        noAmount: "Cost unknown",
        calls: (calls) => `${calls} at unknown price`,
        knownAndUnknown: (amount, calls) =>
          `${amount} + calls of unknown price: ${calls}`,
        unknown: (calls) => `Cost unknown (calls of unknown price: ${calls})`,
        pricedTokens: (tokens) =>
          `Tokens from calls in the cost estimate: ${tokens}`,
        unknownTokens: (tokens) =>
          `Tokens from calls of unknown price: ${tokens}`,
      },
      sessionCounts: {
        status: (status) => STATUS_EN[status],
        slots: "Concurrent slots · whole installation",
        slotsUsed: (used, limit) => [used, ` / ${limit} in use`],
        slotsMeter: "Concurrent slot use, whole installation",
        slotsLine: (inLine, afterReturn) =>
          `Sessions waiting for a slot: ${inLine} · of them, waiting again after giving one up: ${afterReturn}`,
      },
      findings: {
        most_time: "Most time spent",
        fails_often: "Fails most often",
        slowest: "Slowest",
        detail: {
          most_time: (total) => `Total time ${total}`,
          fails_often: (rate) => `Failure rate ${rate}`,
          slowest: (median) => `Median ${median}`,
        },
        none: "None",
      },
      toolTable: {
        title: "By tool",
        name: "Tool",
        calls: "Calls",
        failed: "Failed",
        failureRate: "Failure rate",
        median: "Median",
        max: "Max",
        total: "Total time",
        about: "About",
        note: "Durations are the median and the maximum. A call with no result yet counts in calls only. Open a name to see its failed calls and their sessions.",
        empty: "No tools were called in this period.",
        noMatch: "No tools match.",
      },
      toolsSummary: {
        sentence: ({ period, calls, time, failed, rate }) => [
          `In the ${period}, agents called tools `,
          { strong: `${calls} times` },
          " and spent ",
          { strong: time },
          " running them. ",
          { danger: `${failed} failed` },
          ` (${rate}).`,
        ],
      },
      toolCalls: {
        note: "The totals also include the calls of sessions you can't see.",
        outcome: { ok: "Done", failed: "Failed", unknown: "Unknown" },
        none: "—",
        empty: "No calls you can see in this period.",
        noFailed: "No failed calls you can see in this period.",
      },
      toolsFilter: {
        sort: "Sort",
        by: {
          calls: "Most calls",
          failed: "Highest failure rate",
          time: "Longest total time",
          slow: "Slowest",
        },
        search: "Find a tool by name",
        agent: "Agent",
        allAgents: "All agents",
        unlistedAgent: "Agent not in the list",
      },
      toolDetail: {
        calls: "Calls",
        total: "Total time",
        median: "Median",
        max: "Max",
        failed: "Failed",
        callsValue: (calls) => calls,
        failedValue: (failed, rate) => `${failed} (${rate})`,
        perDay: "Calls per day",
        perDayNote: (days) => `Last ${days} days`,
        perDayChart: ({ name, days, total, peakDay, peak }) =>
          `${name} calls per day, last ${days} days, ${total} in all, most on ${peakDay} with ${peak}`,
        recent: "Recent calls",
        callSort: "Sort calls",
        callSortBy: { recent: "Recent", slowest: "Slowest" },
        callPick: "Calls shown",
        callPicks: { failed: "Failed only", all: "All" },
      },
      head: {
        title: "Usage",
        description:
          "How much agents run, what they spend, and where they wait.",
        tabs: "Usage tabs",
        tab: {
          usage: "Cost",
          now: "Running now",
          tools: "Tool activity",
          limits: "Agent budgets",
        },
        soon: "This screen is not ready yet.",
      },
      usageFilters: USAGE_FILTERS_MESSAGES.en,
      usageKpis: {
        sessions: "Sessions",
        runTime: "Run time",
        estimated: "Estimate",
        costIncomplete:
          "Turns still running or without a reported cost may make this lower than the real cost",
        costSplit: (sessions, conversations) =>
          `Sessions ${sessions} · conversations ${conversations}`,
        costUnknown: (calls, tokens) =>
          `+ calls of unknown price: ${calls} · tokens ${tokens}. Their cost is not known, so it is not in this amount`,
        tokens: "Tokens",
        loading: "Loading usage",
      },
      installationLimits: {
        capacity: "Execution capacity",
        capacityNote: "Applies to the whole installation",
        asOf: (at) => `As of ${at}`,
        slotsInUse: "Slots in use",
        slotsFree: (free) => `${free} free`,
        slotsMeter: "Slot use",
        storage: "Kept input",
        storageMeter: "Kept input use",
        storageNote: "Counts input messages only",
        limits: "Limits",
        item: "Item",
        current: "Current",
        limit: "Limit",
        note: "Note",
        perSession: "Counted per session",
        notSet: "Not set",
        slots: "Concurrent slots",
        slotsRowNote:
          "The installation's cap. Sessions wait when no slot is free",
        storageRowNote:
          "Counts only the input messages sent to sessions; outputs are counted separately",
        outputs: "Output storage",
        outputsRowNote: "Space session outputs take. Shown, never enforced",
        outputsIncompleteNote:
          "Checkpoints from before outputs were counted may remain, so this can be low",
        outputsAtLeast: (bytes) => `At least ${bytes}`,
        noLimit: "No limit",
        sessionCost: "Session cost",
        sessionCostNote:
          "Sessions over the estimated cost limit cannot start new turns",
        sessionTokens: "Session tokens",
        sessionTokensNote:
          "Sessions over the token limit cannot start new turns",
        maxTurn: "Turn time",
        maxTurnNote: "How long one turn may run",
        loading: "Loading limits",
        memberNote: "Applies to your sessions",
        memberSlots: "Concurrent slots per member",
        memberSlotsNote:
          "No cap per member. Members share the installation's slots",
        memberOutputs: "Output storage per member",
        memberOutputsNote: "Outputs are not counted per member",
        notMeasured: "Not measured",
        noFigure: "Not provided",
      },
      usageCostTable: {
        sessions: "Sessions",
        tokens: "Tokens",
        cost: "Cost",
        costShare: (name) => `${name} share of cost`,
        noAgent: "No agent",
        noModel: "Cost without metered calls",
        emptyAgent: "No agent spent anything in this period.",
        emptyModel: "No model was billed in this period.",
        conversation: "Conversations",
        judgment: "Judgment",
        turn: "Turns",
        summary: "Summaries",
        other: "Other",
        person: "People",
        agent: "Agent",
      },
      usageInitiatorSplit: USAGE_INITIATOR_SPLIT_MESSAGES.en,
      usageOutcomes: {
        title: "Cost per outcome",
        description:
          "The cost of the task sessions started in this period and of the conversations that opened them, divided by the outcomes those sessions reached",
        outcome: "Outcome",
        count: "Count",
        costEach: "Cost each",
        kind: { merged_pr: "Merged PRs" },
        empty: "No PR from sessions started in this period was merged.",
        basis: (sessions, cost, conversation) =>
          `The divided cost is ${cost} from ${sessions} task sessions and ${conversation} from the conversations that opened them. The merged PR count and the cost each include preview sessions; the session count does not.`,
        incomplete:
          "Some cost is not reported yet, so the real cost may be higher.",
        fileChanges: (added, modified, removed, unrecorded) =>
          `Files added ${added} · modified ${modified} · removed ${removed}${unrecorded === null ? "" : ` · ${unrecorded} not recorded`}`,
        fileChangesNone: "Change kinds not recorded",
      },
      usageTokenMix: {
        title: "Token mix and cache",
        description: (total) => `${total} tokens from every call, by type`,
        input: "Input",
        output: "Output",
        cacheRead: "Cache read",
        cacheWrite: "Cache write",
        share: (label) => `${label} share of tokens`,
        ioRatio: (ratio) => `Input to output ${ratio} : 1`,
        write5m: "5-minute cache",
        write1h: "1-hour cache",
        // Mid-sentence, so the kind's name in lower case.
        of: (part) => `of which ${part.toLowerCase()}`,
        ofKind: (kind, percent) => `${percent} of ${kind.toLowerCase()}`,
      },
      usageTotals: {
        title: "Totals for the period",
        cost: "Cost",
        sessionsNote: "Started in this period",
        tokensNote: "Tokens of every call",
        perSession: "Cost per session",
        perSessionNote: "Session cost ÷ sessions",
        cacheHit: "Cache hit rate",
        cacheHitNote: "Input read from cache",
        runTimeNote: "Incl. waiting time",
        estimated: "Est.",
      },
      usageTrend: {
        sessions: "Sessions",
        runTime: "Run time",
        tokens: "Tokens",
        day: "Date",
        hours: (hours) => `${hours}h`,
        chart: (title, days, unit) =>
          `${title} per ${unit ?? "day"}, ${days === 1 ? "1 day" : `${days} days`}`,
        week: "Period",
        days: "Days",
        dayCount: (days) => (days === 1 ? "1 day" : `${days} days`),
        empty: "Nothing was recorded in this period.",
      },
      usageToolCalls: USAGE_TOOL_CALLS_MESSAGES.en,
      usageBasis: {
        scope: { me: "My usage", installation: "Whole installation" },
        rule: "A session's cost, tokens and run time count on the day it started; a conversation's cost on the day of each call",
        asOf: (iso) => {
          const { at, day, clock } = utcParts(iso);
          return `As of ${EN_MONTH.format(at)} ${day}, ${clock} · UTC`;
        },
      },
    },
  };

/**
 * A cost as `format.usd` reads it, with the calls of unknown price beside it,
 * or in its place when no amount is known (`amount` null, or 0 with such
 * calls): the session's own cost reads the same.
 */
export function costWithUnknownPrice(
  messages: OperationsMessages,
  amount: string | number | null,
  unknownCalls: number,
): string {
  const { format, unknownPrice } = messages;
  if (unknownCalls === 0) return format.usd(amount ?? 0);
  const calls = format.count(unknownCalls);
  return amount !== null && Number(amount) > 0
    ? unknownPrice.knownAndUnknown(format.usd(amount), calls)
    : unknownPrice.unknown(calls);
}
