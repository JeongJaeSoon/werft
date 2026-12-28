/**
 * The part of `SLACK_NOTICE_MESSAGES` about the card that offers to ask for a
 * refused address (`addressAskText`): its button, and what a press comes to.
 */
export const SLACK_ADDRESS_ASK_NOTICES = {
  ko: {
    addressAsk:
      "막힌 주소 {address}를 열어 달라고 워크스페이스 어드민에게 요청할 수 있어요. 누르기 전에는 요청이 가지 않아요",
    addressAskWhy: "에이전트가 적은 까닭: {why}",
    addressAskSend: "허용 요청",
    addressAsked:
      "{address}의 허용을 요청했어요. 워크스페이스 어드민이 콘솔에서 허용하면 열려요",
    addressAskedBefore:
      "{address}의 허용은 이미 요청돼 있어요. 워크스페이스 어드민이 콘솔에서 허용하면 열려요",
    addressAskOpen: "{address}는 이미 허용돼 있어요",
    addressAskShut:
      "{address}는 워크스페이스 어드민이 막아 둔 주소라 요청할 수 없어요",
    addressAskNoRight:
      "허용 요청은 에이전트 관리자와 워크스페이스 어드민만 보낼 수 있어요",
    addressAskUnavailable:
      "지금은 허용을 요청하지 못했어요. 잠시 뒤 다시 눌러 주세요",
  },
  ja: {
    addressAsk:
      "ブロックされた宛先 {address} の許可をワークスペースの管理者に依頼できます。押すまで依頼は送られません",
    addressAskWhy: "エージェントが書いた理由: {why}",
    addressAskSend: "許可を依頼",
    addressAsked:
      "{address} の許可を依頼しました。ワークスペースの管理者がコンソールで許可すると開きます",
    addressAskedBefore:
      "{address} の許可はすでに依頼されています。ワークスペースの管理者がコンソールで許可すると開きます",
    addressAskOpen: "{address} はすでに許可されています",
    addressAskShut:
      "{address} はワークスペースの管理者がブロックした宛先のため、依頼できません",
    addressAskNoRight:
      "許可を依頼できるのは、エージェントの管理者とワークスペースの管理者だけです",
    addressAskUnavailable:
      "今は許可を依頼できませんでした。しばらくしてからもう一度押してください",
  },
  en: {
    addressAsk:
      "You can ask the workspace admins to allow the blocked address {address}. Nothing is sent until you press",
    addressAskWhy: "The agent's reason: {why}",
    addressAskSend: "Ask to allow",
    addressAsked:
      "Asked to allow {address}. It opens once a workspace admin allows it in the console",
    addressAskedBefore:
      "{address} was asked for already. It opens once a workspace admin allows it in the console",
    addressAskOpen: "{address} is allowed already",
    addressAskShut:
      "{address} can't be asked for: a workspace admin has blocked it",
    addressAskNoRight:
      "Only an admin of this agent or of the workspace can ask for an address",
    addressAskUnavailable:
      "The request couldn't be sent right now. Press again in a moment",
  },
} as const;
