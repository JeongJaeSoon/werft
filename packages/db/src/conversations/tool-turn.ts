import type {
  ConversationId,
  ConversationKind,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import {
  type ConversationToolTurn,
  LOOK_AROUND_CHANNEL_DAY_MS,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { channelKindOf } from "../access-control/index.ts";
import { wokenForUser } from "./turn-asks.ts";

// A conversation turn as its tools are judged by, read alike wherever one is
// asked about: a tool call, a decision, and an answer about to be posted.

export type ToolTurnRow = {
  workspace_id: string;
  agent_id: string;
  conversation_id: ConversationId;
  topic_id: ConversationTopicId;
  requester_kind: string;
  requester_id: string;
  slack_installation_id: string | null;
  kind: ConversationKind;
  team_id: string | null;
  channel_id: string | null;
  person_user_id: string | null;
  managing_team_id: string | null;
  channel_kind: string | null;
  slack_team_id: string | null;
  slack_channel_id: string | null;
  slack_thread_ts: string | null;
  introduction: boolean;
  woken: boolean;
  report_channel_id: string | null;
  report_asked_at: Date | string | null;
};

// Made when asked for: access-control may still be loading when this file is.
export const toolTurnColumns = () => sql`
  t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
  t.requester_kind, t.requester_id, t.slack_installation_id,
  c.kind, c.team_id, c.channel_id, c.person_user_id, c.managing_team_id,
  ${channelKindOf(sql`c`)} AS channel_kind,
  tp.slack_team_id, tp.slack_channel_id, tp.slack_thread_ts,
  EXISTS (SELECT 1 FROM channel_introductions ci
    WHERE ci.turn_id = t.id) AS introduction,
  ${wokenForUser(sql`t.id`)} AS woken,
  lc.channel_id AS report_channel_id, lc.created_at AS report_asked_at`;

export const toolTurnTables = sql`conversation_turns t
  LEFT JOIN look_around_channels lc ON lc.turn_id = t.id
  JOIN conversations c ON c.id = t.conversation_id
    AND c.workspace_id = t.workspace_id AND c.agent_id = t.agent_id
  JOIN conversation_topics tp ON tp.id = t.topic_id
    AND tp.conversation_id = c.id`;

function toolPlaceOf(row: ToolTurnRow): ConversationToolTurn["place"] {
  switch (row.kind) {
    case "channel":
      return {
        kind: "channel",
        teamId: row.team_id as string,
        channelId: row.channel_id as string,
        private: row.channel_kind !== "public_channel",
      };
    case "dm":
      return {
        kind: "dm",
        personUserId: row.person_user_id as string,
        ...(row.slack_team_id !== null &&
          row.slack_channel_id !== null && {
            channel: {
              teamId: row.slack_team_id,
              channelId: row.slack_channel_id,
            },
          }),
      };
    case "team":
      return { kind: "team", managingTeamId: row.managing_team_id as string };
  }
}

export function toolTurnOf(
  turnId: ConversationTurnId,
  row: ToolTurnRow,
): ConversationToolTurn {
  return {
    turnId,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    topicId: row.topic_id,
    requester: { kind: row.requester_kind, id: row.requester_id },
    installationId: row.slack_installation_id,
    place: toolPlaceOf(row),
    thread:
      row.slack_team_id !== null &&
      row.slack_channel_id !== null &&
      row.slack_thread_ts !== null
        ? {
            teamId: row.slack_team_id,
            channelId: row.slack_channel_id,
            ts: row.slack_thread_ts,
          }
        : null,
    ...(row.introduction ? { introduction: true as const } : {}),
    ...(row.woken ? { woken: true as const } : {}),
    ...(row.report_channel_id === null
      ? {}
      : {
          channelReport: {
            channelId: row.report_channel_id,
            since: new Date(
              new Date(row.report_asked_at as Date | string).getTime() -
                LOOK_AROUND_CHANNEL_DAY_MS,
            ),
          },
        }),
  };
}
