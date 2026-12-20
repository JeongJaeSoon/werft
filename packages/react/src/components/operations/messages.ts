import type { SessionStatus, UsageSeriesUnit } from "@werft-ai/contracts";

import type { Locale } from "../../messages/index.ts";
import type { UsageSplit } from "./usage-filters.tsx";
import type { UsageOutcomeKind } from "./usage-outcomes.tsx";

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

export type OperationsTab = "overview" | "usage" | "tools" | "limits";

export interface OperationsHeadMessages {
  readonly title: string;
  readonly description: string;
  readonly tabs: string;
  readonly tab: Readonly<Record<OperationsTab, string>>;
  /** Why a tab that is shown cannot be opened yet. */
  readonly soon: string;
}

export interface UsageFiltersMessages {
  readonly scope: string;
  readonly me: string;
  readonly installation: string;
  readonly period: string;
  readonly days: (days: number) => string;
  readonly team: string;
  readonly allTeams: string;
  readonly agent: string;
  readonly allAgents: string;
  readonly unlistedTeam: string;
  readonly unlistedAgent: string;
  readonly clear: string;
  readonly split: string;
  readonly splits: Readonly<Record<UsageSplit, string>>;
}

export interface UsageKpisMessages {
  readonly sessions: string;
  readonly sessionsNote: string;
  readonly sessionsChart: string;
  readonly runTime: string;
  readonly runTimeNote: string;
  readonly runTimeChart: string;
  readonly cost: string;
  readonly estimated: string;
  readonly costIncomplete: string;
  /** Shown when the period had conversation calls: the cost's two parts. */
  readonly costSplit: (sessions: string, conversations: string) => string;
  /**
   * Shown when sessions of the period called a model nothing prices: the
   * calls and their tokens, which have no amount for the card to hold.
   */
  readonly costUnknown: (calls: string, tokens: string) => string;
  readonly costChart: string;
  readonly tokens: string;
  readonly tokensNote: string;
  readonly tokensChart: string;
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
  readonly memberMonthlyCost: string;
  readonly memberMonthlyCostNote: string;
  readonly memberOutputs: string;
  readonly memberOutputsNote: string;
  /** A figure the platform keeps for no member. */
  readonly notMeasured: string;
  /** Read out in place of the "—" of a figure no API gives. */
  readonly noFigure: string;
}

export interface TeamBudgetsMessages {
  readonly title: string;
  /** This month and how far into it, in the budget zone: "12월 · 16일째". */
  readonly monthDay: (month: number, day: number) => string;
  readonly team: string;
  readonly budget: string;
  readonly spent: string;
  readonly left: string;
  readonly used: string;
  readonly usedMeter: (team: string) => string;
  readonly pace: string;
  readonly out: string;
  /** A day of this month: "12월 20일". */
  readonly day: (month: number, day: number) => string;
  readonly notThisMonth: string;
  readonly spentAll: string;
  /** The server stopped the agents' own work on this team's budget. */
  readonly stopped: string;
  /** Neither a cost nor a token budget is set. */
  readonly noBudget: string;
  /** What a team with no budget means: the agents' own work does not run. */
  readonly noBudgetOut: string;
  /** A token amount in the place of a dollar one, for a token-only budget. */
  readonly tokens: (amount: string) => string;
  readonly note: (stopPercent: number, zone: string) => string;
  readonly empty: string;
  readonly loading: string;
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

/** The tools tab's first card: every tool's calls per day. */
export interface UsageToolCallsMessages {
  readonly title: string;
  /** Beside the period's calls: "실패 536". */
  readonly failed: (failed: string) => string;
  /** Names the chart and table switch. */
  readonly view: string;
  readonly chartView: string;
  readonly tableView: string;
  readonly day: string;
  /** The table's first column when its rows are weeks. */
  readonly week: string;
  /** The table's column of the days in each week. */
  readonly days: string;
  readonly dayCount: (days: number) => string;
  readonly calls: string;
  /** The chart's name: per day or week, over how many days. */
  readonly chart: (days: number, week: boolean) => string;
  readonly tip: (day: string, calls: string, failed: string) => string;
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
  readonly title: string;
  readonly description: string;
  /** The title and description over every owner's sessions. */
  readonly installationTitle: string;
  readonly installationDescription: string;
  readonly status: (status: SessionStatus) => string;
  readonly slots: string;
  readonly slotsUsed: (
    used: string,
    limit: string,
  ) => readonly [string, string];
  readonly slotsMeter: string;
  /** Sessions in line for a slot, and of them those that gave one back. */
  readonly slotsLine: (inLine: string, afterReturn: string) => string;
  readonly loading: string;
}

export interface QueueFlowMessages {
  readonly title: string;
  readonly description: string;
  readonly ended: string;
  readonly endedNote: string;
  readonly waitP95: string;
  readonly waitP95Note: string;
  /** In place of a figure no turn is behind. */
  readonly notMeasured: string;
  /** The note under a figure no turn is behind. */
  readonly noTurn: string;
  readonly loading: string;
}

export interface FindingsMessages {
  readonly most_time: string;
  readonly fails_often: string;
  readonly slowest: string;
  readonly mostTimeDetail: (total: string, share: number) => string;
  readonly failsOftenDetail: (
    calls: string,
    failed: string,
    rate: string,
  ) => string;
  readonly slowestDetail: (median: string, calls: string) => string;
  readonly empty: string;
}

export interface ToolTableMessages {
  readonly name: string;
  readonly calls: string;
  readonly total: string;
  readonly median: string;
  readonly failed: string;
  readonly open: (name: string) => string;
  readonly callsMeter: (name: string) => string;
  readonly empty: string;
  readonly noMatch: string;
  readonly loading: string;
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
  readonly hidden: string;
  readonly outcome: {
    readonly ok: string;
    readonly failed: string;
    readonly unknown: string;
  };
  readonly none: string;
  readonly empty: string;
}

export type ToolSort = "calls" | "time" | "slow" | "failed";

export interface ToolsFilterMessages {
  readonly sort: string;
  readonly by: Readonly<Record<ToolSort, string>>;
  readonly search: string;
  readonly placeholder: string;
  readonly agent: string;
  readonly allAgents: string;
  readonly unlistedAgent: string;
}

export type ToolCallSort = "recent" | "slowest";

export interface ToolDetailMessages {
  /** Read before the tool's name in its heading. */
  readonly label: string;
  readonly calls: string;
  readonly total: string;
  readonly median: string;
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
  /** Names the section's heading while the tools are read. */
  readonly loading: string;
  /** The tool was not called in the period, such as "7일". */
  readonly quiet: (period: string) => string;
}

export interface OperationsMessages {
  readonly format: OperationsFormat;
  readonly unknownPrice: UnknownPriceMessages;
  readonly sessionCounts: SessionCountsMessages;
  readonly queueFlow: QueueFlowMessages;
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
  readonly teamBudgets: TeamBudgetsMessages;
  readonly usageCostTable: UsageCostTableMessages;
  readonly usageInitiatorSplit: UsageInitiatorSplitMessages;
  readonly usageOutcomes: UsageOutcomesMessages;
  readonly usageTokenMix: UsageTokenMixMessages;
  readonly usageTotals: UsageTotalsMessages;
  readonly usageTrend: UsageTrendMessages;
  readonly usageToolCalls: UsageToolCallsMessages;
  readonly usageBasis: UsageBasisMessages;
}

const EN_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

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
        title: "지금 · 내가 볼 수 있는 세션",
        description:
          "공유받았거나 내가 시작한 세션만 셉니다 · 상태를 누르면 세션 목록으로 갑니다 · 30초마다 새로 읽음",
        installationTitle: "지금 · 설치 전체 세션",
        installationDescription:
          "모든 사람의 세션을 셉니다 · 1,000을 넘는 수는 1분마다 다시 센 값입니다 · 30초마다 새로 읽음",
        status: (status) => STATUS_KO[status],
        slots: "동시 실행 슬롯 · 설치 전체",
        slotsUsed: (used, limit) => [used, ` / ${limit} 사용`],
        slotsMeter: "동시 실행 슬롯 사용률, 설치 전체",
        slotsLine: (inLine, afterReturn) =>
          `슬롯을 기다리는 세션 ${inLine} · 그중 슬롯을 넘겨주고 다시 기다리는 세션 ${afterReturn}`,
        loading: "세션 수를 읽는 중",
      },
      queueFlow: {
        title: "실행 대기열 · 최근 1시간",
        description: "설치 전체 · 최근 1시간에 실행된 턴만 셉니다",
        ended: "끝난 턴",
        endedNote: "실행을 시작해 최근 1시간 안에 끝난 턴 수",
        waitP95: "대기 시간 p95",
        waitP95Note: "줄에 선 뒤 실행이 시작되기까지, 턴 95%가 이 안에 시작",
        notMeasured: "잴 수 없음",
        noTurn: "최근 1시간에 실행된 턴이 없습니다",
        loading: "실행 대기열을 읽는 중",
      },
      findings: {
        most_time: "가장 오래 걸리는 도구: ",
        fails_often: "자주 실패하는 도구: ",
        slowest: "가장 느린 도구: ",
        mostTimeDetail: (total, share) =>
          `${total} · 전체 도구 시간의 ${share}%`,
        failsOftenDetail: (calls, failed, rate) =>
          `${calls}번 중 ${failed}번 실패 (${rate})`,
        slowestDetail: (median, calls) => `보통 ${median} · 호출 ${calls}번`,
        empty: "이 기간에 살펴볼 도구가 없습니다.",
      },
      toolTable: {
        name: "이름",
        calls: "호출",
        total: "총 시간",
        median: "보통",
        failed: "실패",
        open: (name) => `${name} 자세히 보기`,
        callsMeter: (name) => `${name} 호출 비율`,
        empty: "이 기간에 불린 도구가 없습니다.",
        noMatch: "찾는 이름의 도구가 없습니다.",
        loading: "도구 목록을 읽는 중",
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
        note: "볼 수 없는 세션은 제목과 링크 없이 시간만 보입니다",
        hidden: "볼 수 없는 세션",
        outcome: { ok: "완료", failed: "실패", unknown: "결과 모름" },
        none: "—",
        empty: "이 기간에 부른 기록이 없습니다.",
      },
      toolsFilter: {
        sort: "정렬",
        by: {
          calls: "많이 쓴 순",
          time: "오래 걸린 순",
          slow: "느린 순",
          failed: "실패",
        },
        search: "도구 찾기",
        placeholder: "도구나 명령 찾기",
        agent: "에이전트",
        allAgents: "모든 에이전트",
        unlistedAgent: "목록에 없는 에이전트",
      },
      toolDetail: {
        label: "선택한 도구",
        calls: "호출",
        total: "총 시간",
        median: "보통",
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
        loading: "도구 목록을 읽는 중",
        quiet: (period) => `최근 ${period} 동안 부르지 않았습니다.`,
      },
      head: {
        title: "사용량·한도",
        description:
          "에이전트가 얼마나 돌고, 얼마나 쓰고, 어디서 막히는지 봅니다.",
        tabs: "사용량·한도 탭",
        tab: {
          overview: "개요",
          usage: "사용량",
          tools: "도구 활동",
          limits: "팀 예산",
        },
        soon: "아직 준비 중인 화면입니다.",
      },
      usageFilters: {
        scope: "집계 범위",
        me: "내 사용량",
        installation: "설치 전체",
        period: "기간",
        days: (days) => `${days}일`,
        team: "팀",
        allTeams: "모든 팀",
        agent: "에이전트",
        allAgents: "모든 에이전트",
        unlistedTeam: "목록에 없는 팀",
        unlistedAgent: "목록에 없는 에이전트",
        clear: "필터 지우기",
        split: "나눠 보기",
        splits: { agent: "에이전트", model: "모델", user: "사람", team: "팀" },
      },
      usageKpis: {
        sessions: "세션",
        sessionsNote: "이 기간에 시작한 세션",
        sessionsChart: "일자별 세션 수",
        runTime: "실행 시간",
        runTimeNote: "턴 시작부터 끝까지, 답을 기다린 시간 포함",
        runTimeChart: "일자별 실행 시간",
        cost: "비용",
        estimated: "추정",
        costIncomplete:
          "진행 중이거나 비용을 보고하지 않은 턴이 있어 실제보다 적을 수 있음",
        costSplit: (sessions, conversations) =>
          `세션 ${sessions} · 대화 ${conversations}`,
        costUnknown: (calls, tokens) =>
          `+ 단가 미상 ${calls}건 · 토큰 ${tokens}. 금액을 알 수 없어 비용에 들어 있지 않습니다`,
        costChart: "일자별 비용",
        tokens: "토큰",
        tokensNote: "모든 호출의 토큰",
        tokensChart: "일자별 토큰",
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
        limits: "적용 중인 한도",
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
        memberMonthlyCost: "구성원당 월 비용",
        memberMonthlyCostNote: "구성원별 월 비용 한도는 없습니다",
        memberOutputs: "구성원당 성과물 저장",
        memberOutputsNote: "구성원별 성과물 용량은 세지 않습니다",
        notMeasured: "미계측",
        noFigure: "제공 안 됨",
      },
      teamBudgets: {
        title: "팀의 월 예산",
        monthDay: (month, day) => `${month}월 · ${day}일째`,
        team: "팀",
        budget: "예산",
        spent: "쓴 돈",
        left: "남은 돈",
        used: "쓴 정도",
        usedMeter: (team) => `${team} 예산을 쓴 정도`,
        pace: "하루 평균",
        out: "이 속도면 다 쓰는 날",
        day: (month, day) => `${month}월 ${day}일`,
        notThisMonth: "이번 달 안에는 다 쓰지 않음",
        spentAll: "다 씀",
        stopped: "에이전트 스스로 하는 작업 멈춤",
        noBudget: "예산 없음",
        noBudgetOut: "에이전트 스스로 하는 작업은 실행 안 됨",
        tokens: (amount) => `${amount} 토큰`,
        note: (stopPercent, zone) =>
          `팀 예산은 사람이나 API 키가 시키지 않고 에이전트가 스스로 연 작업에 매깁니다. 비용이나 토큰이 예산의 ${stopPercent}%에 닿으면 그 작업이 멈추고, 다음 달 1일(${zone})이나 관리자가 예산을 올리면 다시 시작합니다.`,
        empty: "팀이 없습니다.",
        loading: "팀 예산을 읽는 중",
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
      usageInitiatorSplit: {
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
      usageToolCalls: {
        title: "도구 호출",
        failed: (failed) => `실패 ${failed}`,
        view: "보기",
        chartView: "그래프와 숫자",
        tableView: "표",
        day: "날짜",
        week: "기간",
        days: "일수",
        dayCount: (days) => `${days}일`,
        calls: "도구 호출",
        chart: (days, week) =>
          `${week ? "주별" : "일자별"} 도구 호출, ${days}일`,
        tip: (day, calls, failed) => `${day} · 호출 ${calls} · 실패 ${failed}`,
      },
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
        title: "現在 · 閲覧できるセッション",
        description:
          "共有されたか自分が開始したセッションのみ数えます · 状態を押すとセッション一覧へ移動します · 30秒ごとに再読み込み",
        installationTitle: "現在 · インストール全体のセッション",
        installationDescription:
          "全員のセッションを数えます · 1,000を超える数は1分ごとに数え直した値です · 30秒ごとに再読み込み",
        status: (status) => STATUS_JA[status],
        slots: "同時実行スロット · インストール全体",
        slotsUsed: (used, limit) => [used, ` / ${limit} 使用中`],
        slotsMeter: "同時実行スロット使用率、インストール全体",
        slotsLine: (inLine, afterReturn) =>
          `スロットを待つセッション ${inLine} · うちスロットを譲って再び待つセッション ${afterReturn}`,
        loading: "セッション数を読み込み中",
      },
      queueFlow: {
        title: "実行キュー · 直近1時間",
        description:
          "インストール全体 · 直近1時間に実行されたターンのみ数えます",
        ended: "終了したターン",
        endedNote: "実行を始め、直近1時間に終了したターン数",
        waitP95: "待ち時間 p95",
        waitP95Note:
          "列に並んでから実行が始まるまで。ターンの95%がこの時間内に開始",
        notMeasured: "測定できません",
        noTurn: "直近1時間に実行されたターンはありません",
        loading: "実行キューを読み込み中",
      },
      findings: {
        most_time: "最も時間がかかるツール: ",
        fails_often: "よく失敗するツール: ",
        slowest: "最も遅いツール: ",
        mostTimeDetail: (total, share) =>
          `${total} · ツール時間全体の${share}%`,
        failsOftenDetail: (calls, failed, rate) =>
          `${calls}回中${failed}回失敗 (${rate})`,
        slowestDetail: (median, calls) =>
          `中央値 ${median} · 呼び出し${calls}回`,
        empty: "この期間に確認するツールはありません。",
      },
      toolTable: {
        name: "名前",
        calls: "呼び出し",
        total: "合計時間",
        median: "中央値",
        failed: "失敗",
        open: (name) => `${name} の詳細を見る`,
        callsMeter: (name) => `${name} の呼び出し比率`,
        empty: "この期間に呼ばれたツールはありません。",
        noMatch: "その名前のツールはありません。",
        loading: "ツール一覧を読み込み中",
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
        note: "閲覧できないセッションはタイトルとリンクなしで時間のみ表示します",
        hidden: "閲覧できないセッション",
        outcome: { ok: "完了", failed: "失敗", unknown: "結果不明" },
        none: "—",
        empty: "この期間の呼び出し記録はありません。",
      },
      toolsFilter: {
        sort: "並べ替え",
        by: {
          calls: "呼び出し回数が多い順",
          time: "合計時間順",
          slow: "遅い順",
          failed: "失敗",
        },
        search: "ツールを検索",
        placeholder: "ツールやコマンドを検索",
        agent: "エージェント",
        allAgents: "すべてのエージェント",
        unlistedAgent: "一覧にないエージェント",
      },
      toolDetail: {
        label: "選択したツール",
        calls: "呼び出し",
        total: "合計時間",
        median: "中央値",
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
        loading: "ツール一覧を読み込み中",
        quiet: (period) => `${period}のあいだ呼ばれていません。`,
      },
      head: {
        title: "使用量・上限",
        description:
          "エージェントがどれだけ動き、どれだけ使い、どこで詰まっているかを見ます。",
        tabs: "使用量・上限タブ",
        tab: {
          overview: "概要",
          usage: "使用量",
          tools: "ツールの活動",
          limits: "チーム予算",
        },
        soon: "この画面はまだ準備中です。",
      },
      usageFilters: {
        scope: "集計範囲",
        me: "自分の使用量",
        installation: "インストール全体",
        period: "期間",
        days: (days) => `${days}日`,
        team: "チーム",
        allTeams: "すべてのチーム",
        agent: "エージェント",
        allAgents: "すべてのエージェント",
        unlistedTeam: "一覧にないチーム",
        unlistedAgent: "一覧にないエージェント",
        clear: "フィルターを解除",
        split: "内訳",
        splits: {
          agent: "エージェント",
          model: "モデル",
          user: "人",
          team: "チーム",
        },
      },
      usageKpis: {
        sessions: "セッション",
        sessionsNote: "この期間に開始したセッション",
        sessionsChart: "日別セッション数",
        runTime: "実行時間",
        runTimeNote: "ターンの開始から終了まで、回答待ちの時間を含みます",
        runTimeChart: "日別実行時間",
        cost: "コスト",
        estimated: "推定",
        costIncomplete:
          "実行中またはコスト未報告のターンがあるため、実際より少ない可能性があります",
        costSplit: (sessions, conversations) =>
          `セッション ${sessions} · 会話 ${conversations}`,
        costUnknown: (calls, tokens) =>
          `+ 単価不明 ${calls}件 · トークン ${tokens}。金額が分からないため、コストには含まれていません`,
        costChart: "日別コスト",
        tokens: "トークン",
        tokensNote: "すべての呼び出しのトークン",
        tokensChart: "日別トークン",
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
        limits: "適用中の上限",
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
        memberMonthlyCost: "メンバーあたりの月間コスト",
        memberMonthlyCostNote: "メンバーごとの月間コスト上限はありません",
        memberOutputs: "メンバーあたりの成果物の保存",
        memberOutputsNote: "メンバーごとの成果物の容量は数えません",
        notMeasured: "未計測",
        noFigure: "提供なし",
      },
      teamBudgets: {
        title: "チームの月間予算",
        monthDay: (month, day) => `${month}月・${day}日目`,
        team: "チーム",
        budget: "予算",
        spent: "使用額",
        left: "残額",
        used: "使用率",
        usedMeter: (team) => `${team}の予算の使用率`,
        pace: "1日平均",
        out: "このペースで使い切る日",
        day: (month, day) => `${month}月${day}日`,
        notThisMonth: "今月中は使い切らない",
        spentAll: "使い切り",
        stopped: "エージェントが自ら行う作業を停止中",
        noBudget: "予算なし",
        noBudgetOut: "エージェントが自ら行う作業は実行されない",
        tokens: (amount) => `${amount} トークン`,
        note: (stopPercent, zone) =>
          `チーム予算は、人や API キーの指示ではなくエージェントが自ら開いた作業にかかります。コストかトークンが予算の${stopPercent}%に達すると、その作業は止まり、翌月1日(${zone})か、管理者が予算を上げると再開します。`,
        empty: "チームがありません。",
        loading: "チーム予算を読み込み中",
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
      usageInitiatorSplit: {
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
      usageToolCalls: {
        title: "ツール呼び出し",
        failed: (failed) => `失敗 ${failed}`,
        view: "表示",
        chartView: "グラフと数値",
        tableView: "表",
        day: "日付",
        week: "期間",
        days: "日数",
        dayCount: (days) => `${days}日間`,
        calls: "ツール呼び出し",
        chart: (days, week) =>
          `${week ? "週別" : "日別"}ツール呼び出し、${days}日`,
        tip: (day, calls, failed) =>
          `${day} · 呼び出し ${calls} · 失敗 ${failed}`,
      },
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
        title: "Now · sessions you can see",
        description:
          "Counts only sessions shared with you or started by you · Pick a status to open the session list · Refreshed every 30 seconds",
        installationTitle: "Now · sessions across the installation",
        installationDescription:
          "Counts everyone's sessions · A count over 1,000 is the one taken each minute · Refreshed every 30 seconds",
        status: (status) => STATUS_EN[status],
        slots: "Concurrent slots · whole installation",
        slotsUsed: (used, limit) => [used, ` / ${limit} in use`],
        slotsMeter: "Concurrent slot use, whole installation",
        slotsLine: (inLine, afterReturn) =>
          `Sessions waiting for a slot: ${inLine} · of them, waiting again after giving one up: ${afterReturn}`,
        loading: "Loading session counts",
      },
      queueFlow: {
        title: "Execution queue · last hour",
        description:
          "Whole installation · counts only turns that ran in the last hour",
        ended: "Turns finished",
        endedNote: "Turns that started running and finished in the last hour",
        waitP95: "Wait time p95",
        waitP95Note:
          "From joining the line to starting to run; 95% of turns started within this",
        notMeasured: "Not measurable",
        noTurn: "No turn ran in the last hour",
        loading: "Loading the execution queue",
      },
      findings: {
        most_time: "Takes the most time: ",
        fails_often: "Fails often: ",
        slowest: "Slowest: ",
        mostTimeDetail: (total, share) =>
          `${total} · ${share}% of all tool time`,
        failsOftenDetail: (calls, failed, rate) =>
          `${failed} of ${calls} calls failed (${rate})`,
        slowestDetail: (median, calls) => `Median ${median} · ${calls} calls`,
        empty: "Nothing to look at in this period.",
      },
      toolTable: {
        name: "Name",
        calls: "Calls",
        total: "Total",
        median: "Median",
        failed: "Failed",
        open: (name) => `Show ${name}`,
        callsMeter: (name) => `${name} share of calls`,
        empty: "No tools were called in this period.",
        noMatch: "No tool has that name.",
        loading: "Loading tools",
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
        note: "Sessions you cannot see show only their times, with no title or link",
        hidden: "Session you cannot see",
        outcome: { ok: "Done", failed: "Failed", unknown: "Unknown" },
        none: "—",
        empty: "No calls in this period.",
      },
      toolsFilter: {
        sort: "Sort",
        by: {
          calls: "Most used",
          time: "Most time",
          slow: "Slowest",
          failed: "Failed",
        },
        search: "Find a tool",
        placeholder: "Find a tool or command",
        agent: "Agent",
        allAgents: "All agents",
        unlistedAgent: "Agent not in the list",
      },
      toolDetail: {
        label: "Selected tool",
        calls: "Calls",
        total: "Total",
        median: "Median",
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
        loading: "Loading tools",
        quiet: (period) => `Not called in the last ${period}.`,
      },
      head: {
        title: "Usage & limits",
        description:
          "See how much agents run, what they spend, and where they get stuck.",
        tabs: "Usage & limits tabs",
        tab: {
          overview: "Overview",
          usage: "Usage",
          tools: "Tool activity",
          limits: "Team budgets",
        },
        soon: "This screen is not ready yet.",
      },
      usageFilters: {
        scope: "Scope",
        me: "My usage",
        installation: "Whole installation",
        period: "Period",
        days: (days) => `${days} days`,
        team: "Team",
        allTeams: "All teams",
        agent: "Agent",
        allAgents: "All agents",
        unlistedTeam: "Team not in the list",
        unlistedAgent: "Agent not in the list",
        clear: "Clear filters",
        split: "Split by",
        splits: {
          agent: "Agent",
          model: "Model",
          user: "Person",
          team: "Team",
        },
      },
      usageKpis: {
        sessions: "Sessions",
        sessionsNote: "Sessions started in this period",
        sessionsChart: "Sessions per day",
        runTime: "Run time",
        runTimeNote:
          "From each turn's start to its end, time waiting for answers included",
        runTimeChart: "Run time per day",
        cost: "Cost",
        estimated: "Estimate",
        costIncomplete:
          "Turns still running or without a reported cost may make this lower than the real cost",
        costSplit: (sessions, conversations) =>
          `Sessions ${sessions} · conversations ${conversations}`,
        costUnknown: (calls, tokens) =>
          `+ calls of unknown price: ${calls} · tokens ${tokens}. Their cost is not known, so it is not in this amount`,
        costChart: "Cost per day",
        tokens: "Tokens",
        tokensNote: "Tokens from every call",
        tokensChart: "Tokens per day",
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
        limits: "Active limits",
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
        memberMonthlyCost: "Monthly cost per member",
        memberMonthlyCostNote: "No monthly cost limit per member",
        memberOutputs: "Output storage per member",
        memberOutputsNote: "Outputs are not counted per member",
        notMeasured: "Not measured",
        noFigure: "Not provided",
      },
      teamBudgets: {
        title: "Monthly team budgets",
        monthDay: (month, day) => `${EN_MONTHS[month - 1]} · day ${day}`,
        team: "Team",
        budget: "Budget",
        spent: "Spent",
        left: "Left",
        used: "Used",
        usedMeter: (team) => `Share of ${team}'s budget used`,
        pace: "Per day",
        out: "Runs out at this pace",
        day: (month, day) => `${EN_MONTHS[month - 1]} ${day}`,
        notThisMonth: "Not within this month",
        spentAll: "Used up",
        stopped: "Agents' own work stopped",
        noBudget: "No budget",
        noBudgetOut: "Agents' own work does not run",
        tokens: (amount) => `${amount} tokens`,
        note: (stopPercent, zone) =>
          `A team budget is charged for work an agent opens on its own, not for work a person or an API key asks for. When cost or tokens reach ${stopPercent}% of the budget, that work stops until the 1st of next month (${zone}), or until an admin raises the budget.`,
        empty: "No teams.",
        loading: "Loading team budgets",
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
      usageInitiatorSplit: {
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
      usageToolCalls: {
        title: "Tool calls",
        failed: (failed) => `${failed} failed`,
        view: "View",
        chartView: "Chart and figure",
        tableView: "Table",
        day: "Date",
        week: "Period",
        days: "Days",
        dayCount: (days) => (days === 1 ? "1 day" : `${days} days`),
        calls: "Tool calls",
        chart: (days, week) =>
          `Tool calls per ${week ? "week" : "day"}, ${days === 1 ? "1 day" : `${days} days`}`,
        tip: (day, calls, failed) =>
          `${day} · Calls ${calls} · Failed ${failed}`,
      },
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
