import type { UserLocale } from "../access-control/auth.ts";

/**
 * Why a turn left the workspace's MCP servers unused: a channel it answers in
 * is shared with another organization, a guest or a person of another one
 * asked, Slack could not tell whether the place is shared or who asked, or
 * such a person asked for another turn of the same work.
 */
export const WORKSPACE_TOOLS_SKIPPED_REASONS = [
  "shared_channel",
  "requester",
  "unconfirmed",
  "earlier_requester",
] as const;
export type WorkspaceToolsSkippedReason =
  (typeof WORKSPACE_TOOLS_SKIPPED_REASONS)[number];

/** The one line under the turn's answer, in Slack and on the web; never says who. */
export const WORKSPACE_TOOLS_NOTICES = {
  ko: {
    shared_channel:
      "이 채널은 외부와 공유되어 있어 워크스페이스에 연결된 도구를 쓰지 않았어요",
    requester:
      "게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스에 연결된 도구를 쓰지 않았어요",
    unconfirmed:
      "Slack에서 이 채널의 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스에 연결된 도구를 쓰지 않았어요",
    earlier_requester:
      "게스트나 확인되지 않은 사람이 이 작업에 참여해, 연결된 도구를 잠시 쓸 수 없어요. 잠시 뒤 다시 부르거나 새 작업으로 시작하세요.",
  },
  ja: {
    shared_channel:
      "このチャンネルは外部と共有されているため、ワークスペースに接続されたツールは使いませんでした",
    requester:
      "ゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした",
    unconfirmed:
      "Slackでこのチャンネルの共有状況または依頼した人を確認できなかったため、ワークスペースに接続されたツールは使いませんでした",
    earlier_requester:
      "この作業にゲストまたは確認できない人が参加したため、接続されたツールを一時的に使えません。しばらくしてからもう一度呼び出すか、新しい作業として始めてください",
  },
  en: {
    shared_channel:
      "This channel is shared with another organization, so tools connected to the workspace were not used",
    requester:
      "A guest or someone from another organization took part in this request, so tools connected to the workspace were not used",
    unconfirmed:
      "Slack could not confirm whether this channel is shared or who made this request, so tools connected to the workspace were not used",
    earlier_requester:
      "A guest or someone who could not be confirmed took part in this work, so connected tools cannot be used for now. Ask again later, or start this as new work",
  },
} as const satisfies Record<
  UserLocale,
  Record<WorkspaceToolsSkippedReason, string>
>;
