import { pullRequestAddress } from "@werft-ai/contracts";
import type { UsageRecentAchievementRecord } from "@werft-ai/platform";

export type RecentAchievementRow = {
  id: string;
  created_at: Date | string;
  visible: boolean;
  session_id: string;
  session_title: string | null;
  rule_id: string;
  rule_title: string;
  title: string;
  link: string;
  type_key: string;
  type_name: string;
  agent_id: string | null;
  agent_name: string | null;
  session_cost_usd: string;
  session_achievement_count: number;
  evidence_kind: UsageRecentAchievementRecord["evidenceKind"];
  judge: UsageRecentAchievementRecord["judge"];
  review_state: UsageRecentAchievementRecord["reviewState"];
  file_changes: UsageRecentAchievementRecord["fileChanges"];
};

/**
 * A row of a session the viewer cannot see keeps what cannot name it: its
 * link only as a pull request's address, its file counts as they are.
 */
export function recentAchievement(
  row: RecentAchievementRow,
): UsageRecentAchievementRecord {
  const shown = {
    id: row.id,
    createdAt: new Date(row.created_at),
    ruleId: row.rule_id,
    ruleTitle: row.rule_title,
    evidenceKind: row.evidence_kind,
    judge: row.judge,
    reviewState: row.review_state,
    typeKey: row.type_key,
    typeName: row.type_name,
    agentId: row.agent_id,
    agentName: row.agent_name,
    sessionCostUsd: row.session_cost_usd,
    sessionAchievementCount: row.session_achievement_count,
    fileChanges: row.file_changes,
  };
  return row.visible
    ? {
        ...shown,
        hidden: false,
        sessionId: row.session_id,
        sessionTitle: row.session_title,
        title: row.title,
        link: row.link,
      }
    : { ...shown, hidden: true, link: pullRequestAddress(row.link) };
}
