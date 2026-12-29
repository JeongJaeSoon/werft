import type { UserLocale } from "../access-control/auth.ts";
import type { McpRefusal } from "../api/turn.ts";
import type { SlackNoticeName, SlackSaid } from "./slack-notice-kinds.ts";

type Said = {
  /** Whose account the call went out on, and so who can see to it. */
  reconnect: Record<"own" | "agent" | "workspace", string>;
  forbidden: Record<"own" | "agent" | "workspace", string>;
  not_connected: string;
  no_account: string;
  new_session: string;
  new_key: string;
  blocked: string;
  unavailable: string;
};

const MESSAGES: Readonly<Record<UserLocale, Said>> = {
  ko: {
    reconnect: {
      own: "{server} 연결이 풀려서 쓰지 못했어요. 웹에서 다시 연결한 뒤 한 번 더 부탁해 주세요.",
      agent:
        "{server} 연결이 풀려서 쓰지 못했어요. 에이전트 관리자에게 다시 연결해 달라고 해 주세요.",
      workspace:
        "{server} 연결이 풀려서 쓰지 못했어요. 워크스페이스 오너에게 다시 연결해 달라고 해 주세요.",
    },
    forbidden: {
      own: "{server}에서 이 계정으로는 할 수 없다고 했어요. {server}에서 계정의 권한을 확인해 주세요.",
      agent:
        "{server}에서 이 계정으로는 할 수 없다고 했어요. 에이전트 관리자에게 계정의 권한을 확인해 달라고 해 주세요.",
      workspace:
        "{server}에서 이 계정으로는 할 수 없다고 했어요. 워크스페이스 오너에게 계정의 권한을 확인해 달라고 해 주세요.",
    },
    not_connected:
      "{server} 계정이 연결되어 있지 않아 쓰지 못했어요. 웹에서 연결한 뒤 다시 부탁해 주세요.",
    no_account:
      "{server}에 연결된 계정이 없어 쓰지 못했어요. 에이전트 관리자에게 연결해 달라고 해 주세요.",
    new_session:
      "이 작업에서는 에이전트의 {server} 계정을 쓸 수 없어요. 새 작업을 직접 시작해 다시 부탁해 주세요.",
    new_key:
      "이 API 키로는 에이전트의 {server} 계정을 쓸 수 없어요. 에이전트의 팀 사람이나 에이전트 관리자가 새 키를 만들고, 그 키로 새 세션을 시작해 주세요.",
    blocked:
      "{server}의 이 도구는 쓰지 못하게 설정되어 있어요. 필요하면 에이전트 관리자에게 물어봐 주세요.",
    unavailable:
      "지금은 {server} 서버를 쓸 수 없어요. 워크스페이스 오너에게 확인해 달라고 해 주세요.",
  },
  en: {
    reconnect: {
      own: "I couldn't use {server} because its connection has ended. Connect it again on the web, then ask me again.",
      agent:
        "I couldn't use {server} because its connection has ended. Ask an agent manager to connect it again.",
      workspace:
        "I couldn't use {server} because its connection has ended. Ask a workspace owner to connect it again.",
    },
    forbidden: {
      own: "{server} said this account can't do that. Check the account's permissions in {server}.",
      agent:
        "{server} said this account can't do that. Ask an agent manager to check the account's permissions.",
      workspace:
        "{server} said this account can't do that. Ask a workspace owner to check the account's permissions.",
    },
    not_connected:
      "I couldn't use {server} because your account isn't connected. Connect it on the web, then ask me again.",
    no_account:
      "I couldn't use {server} because no account is connected to it. Ask an agent manager to connect one.",
    new_session:
      "I can't use the agent's {server} account in this work. Start new work yourself and ask me again there.",
    new_key:
      "The agent's {server} account can't be used with this API key. Have someone on the agent's team or an agent manager make a new key, and start a new session with it.",
    blocked:
      "This {server} tool is set not to be used. If you need it, ask an agent manager.",
    unavailable:
      "{server} can't be used right now. Ask a workspace owner to check it.",
  },
  ja: {
    reconnect: {
      own: "{server}の連携が切れているため、使えませんでした。ウェブで連携し直してから、もう一度依頼してください。",
      agent:
        "{server}の接続が切れているため、使えませんでした。エージェント管理者に再接続を依頼してください。",
      workspace:
        "{server}の接続が切れているため、使えませんでした。ワークスペースオーナーに再接続を依頼してください。",
    },
    forbidden: {
      own: "{server}から、このアカウントではできないと返答がありました。{server}でアカウントの権限を確認してください。",
      agent:
        "{server}から、このアカウントではできないと返答がありました。エージェント管理者に、アカウントの権限を確認するよう依頼してください。",
      workspace:
        "{server}から、このアカウントではできないと返答がありました。ワークスペースオーナーに、アカウントの権限を確認するよう依頼してください。",
    },
    not_connected:
      "{server}のアカウントが連携されていないため、使えませんでした。ウェブで連携してから、もう一度依頼してください。",
    no_account:
      "{server}に接続されたアカウントがないため、使えませんでした。エージェント管理者に接続を依頼してください。",
    new_session:
      "この作業では、エージェントの{server}アカウントを使えません。ご自身で新しい作業を開始して、もう一度依頼してください。",
    new_key:
      "このAPIキーでは、エージェントの{server}アカウントを使えません。エージェントのチームの人かエージェント管理者が新しいキーを作り、そのキーで新しいセッションを開始してください。",
    blocked:
      "{server}のこのツールは、使わないように設定されています。必要な場合は、エージェント管理者に相談してください。",
    unavailable:
      "今は{server}を使えません。ワークスペースオーナーに確認を依頼してください。",
  },
};

/**
 * What the person who asked for a turn is told, alone, of an MCP server that
 * did not take a call of it.
 */
export function slackMcpRefusalSaid(
  locale: UserLocale,
  refusal: McpRefusal,
): SlackSaid {
  const said = MESSAGES[locale];
  const line =
    "account" in refusal
      ? said[refusal.reason][refusal.account]
      : said[refusal.reason];
  return {
    tells: tellsOf(refusal),
    text: line.replaceAll("{server}", () => refusal.server),
  };
}

function tellsOf(refusal: McpRefusal): SlackNoticeName {
  switch (refusal.reason) {
    case "reconnect":
      return refusal.account === "own"
        ? "tool.reconnect_own"
        : "tool.reconnect";
    case "forbidden":
      return refusal.account === "own" ? "tool.refused_own" : "tool.refused";
    case "not_connected":
      return "tool.connect_own";
    case "no_account":
      return "tool.unconnected";
    case "new_session":
    case "new_key":
    case "blocked":
    case "unavailable":
      return "tool.off";
  }
}
