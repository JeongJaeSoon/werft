import type { UserLocale } from "@werft-ai/contracts";

/**
 * One direct message to a person per change of the agent's managing team that
 * cancelled what they asked for. By how the key starts, `agentAdminDmHolds`
 * knows that its person need not manage the agent.
 */
export const addressRequestsCancelledDmKey = (
  agentId: string,
  userId: string,
  changeId: string,
): string => `address-requests-cancelled:${agentId}:${userId}:${changeId}`;

/** How many addresses the message names; the rest are counted. */
const NAMED = 10;

/** Says that the team changed, never to which: the person may not see it. */
export function addressRequestsCancelledText(
  locale: UserLocale,
  agent: string,
  addresses: readonly string[],
): string {
  const named = addresses.slice(0, NAMED).join(", ");
  const more = addresses.length - NAMED;
  switch (locale) {
    case "ko":
      return `에이전트 ${agent}의 담당 팀이 바뀌어 주소 허용 요청을 취소했습니다: ${named}${more > 0 ? ` 외 ${more}개` : ""}`;
    case "ja":
      return `エージェント ${agent} の担当チームが変わったため、アドレスの許可申請を取り消しました: ${named}${more > 0 ? ` ほか${more}件` : ""}`;
    case "en":
      return `The responsible team of agent ${agent} changed, so your request to allow these addresses was cancelled: ${named}${more > 0 ? ` and ${more} more` : ""}`;
  }
}
