import type { UserLocale } from "@werft-ai/contracts";
import { ADDRESS_DM_TO } from "../access-control/ports/address-dm-to.ts";

/**
 * One direct message to a person per change of the agent's managing team that
 * cancelled what they asked for.
 */
export const addressRequestsCancelledDmKey = (
  agentId: string,
  userId: string,
  changeId: string,
): string =>
  `${ADDRESS_DM_TO["addresses.cancelled"].key}${agentId}:${userId}:${changeId}`;

/** One to a person per answer of an owner's, told as the one above. */
export const addressRequestsDecidedDmKey = (
  agentId: string,
  userId: string,
  requestId: string,
): string =>
  `${ADDRESS_DM_TO["addresses.decided"].key}${agentId}:${userId}:${requestId}`;

/** How many addresses the message names; the rest are counted. */
const NAMED = 10;

const MORE: Record<UserLocale, (more: number) => string> = {
  ko: (more) => ` 외 ${more}개`,
  ja: (more) => ` ほか${more}件`,
  en: (more) => ` and ${more} more`,
};

function listed(locale: UserLocale, addresses: readonly string[]): string {
  const more = addresses.length - NAMED;
  return `${addresses.slice(0, NAMED).join(", ")}${more > 0 ? MORE[locale](more) : ""}`;
}

/** Says that the team changed, never to which: the person may not see it. */
export function addressRequestsCancelledText(
  locale: UserLocale,
  agent: string,
  addresses: readonly string[],
): string {
  const named = listed(locale, addresses);
  switch (locale) {
    case "ko":
      return `에이전트 ${agent}의 담당 팀이 바뀌어 주소 허용 요청을 취소했습니다: ${named}`;
    case "ja":
      return `エージェント ${agent} の担当チームが変わったため、アドレスの許可申請を取り消しました: ${named}`;
    case "en":
      return `The responsible team of agent ${agent} changed, so your request to allow these addresses was cancelled: ${named}`;
  }
}

/** `reason`: why an owner returned it; null when they allowed it. */
export function addressRequestsDecidedText(
  locale: UserLocale,
  agent: string,
  addresses: readonly string[],
  reason: string | null,
): string {
  const named = listed(locale, addresses);
  switch (locale) {
    case "ko":
      return reason === null
        ? `요청한 주소가 허용되었습니다: ${named}\n에이전트 ${agent}에게 다시 시키면 이어서 할 수 있습니다.`
        : `에이전트 ${agent}의 주소 허용 요청이 거절되었습니다: ${named}\n이유: ${reason}`;
    case "ja":
      return reason === null
        ? `申請したアドレスが許可されました: ${named}\nエージェント ${agent} にもう一度頼むと、続きを進められます。`
        : `エージェント ${agent} のアドレスの許可申請が却下されました: ${named}\n理由: ${reason}`;
    case "en":
      return reason === null
        ? `The addresses you asked for are allowed now: ${named}\nAsk agent ${agent} again to go on with the work.`
        : `Your request to allow addresses for agent ${agent} was returned: ${named}\nReason: ${reason}`;
  }
}
