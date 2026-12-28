import type { Locale } from "../../messages/index.ts";
import type { UsageSplit } from "./usage-filters.tsx";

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
  /** A phone's button that opens every filter but the period. */
  readonly filter: string;
  readonly clear: string;
  readonly split: string;
  readonly splits: Readonly<Record<UsageSplit, string>>;
}

export const USAGE_FILTERS_MESSAGES: Readonly<
  Record<Locale, UsageFiltersMessages>
> = {
  ko: {
    scope: "집계 범위",
    me: "내 사용량",
    installation: "워크스페이스 전체",
    period: "기간",
    days: (days) => `${days}일`,
    team: "팀",
    allTeams: "모든 팀",
    agent: "에이전트",
    allAgents: "모든 에이전트",
    unlistedTeam: "목록에 없는 팀",
    unlistedAgent: "목록에 없는 에이전트",
    filter: "필터",
    clear: "필터 지우기",
    split: "나눠 보기",
    splits: { agent: "에이전트", model: "모델", user: "사람", team: "팀" },
  },
  en: {
    scope: "Scope",
    me: "My usage",
    installation: "Whole workspace",
    period: "Period",
    days: (days) => `${days} days`,
    team: "Team",
    allTeams: "All teams",
    agent: "Agent",
    allAgents: "All agents",
    unlistedTeam: "Team not in the list",
    unlistedAgent: "Agent not in the list",
    filter: "Filter",
    clear: "Clear filters",
    split: "Split by",
    splits: {
      agent: "Agent",
      model: "Model",
      user: "Person",
      team: "Team",
    },
  },
  ja: {
    scope: "集計範囲",
    me: "自分の使用量",
    installation: "ワークスペース全体",
    period: "期間",
    days: (days) => `${days}日`,
    team: "チーム",
    allTeams: "すべてのチーム",
    agent: "エージェント",
    allAgents: "すべてのエージェント",
    unlistedTeam: "一覧にないチーム",
    unlistedAgent: "一覧にないエージェント",
    filter: "フィルター",
    clear: "フィルターを解除",
    split: "内訳",
    splits: {
      agent: "エージェント",
      model: "モデル",
      user: "人",
      team: "チーム",
    },
  },
};
