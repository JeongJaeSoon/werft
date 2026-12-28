import {
  type McpConfirmView,
  SLACK_INTERACTION_ACTIONS,
  spelledOut,
  type UserLocale,
} from "@werft-ai/contracts";
import { button, plain } from "./slack-prompts.ts";

// What a permission card adds when the call's MCP server itself asks: its
// words, its options as buttons, and whom a lasting one is for.

type Owner = McpConfirmView["account"]["owner"];

const COPY: Readonly<
  Record<
    UserLocale,
    {
      asks: (server: string, account: string) => string;
      account: Record<Owner, string>;
      once: string;
      who: Record<Owner, string>;
      reach: Record<Owner, string>;
      days: (days: number) => string;
    }
  >
> = {
  ko: {
    asks: (server, account) => `MCP 서버 ${server}의 확인 요청 · ${account}`,
    account: {
      workspace: "워크스페이스 계정",
      agent: "에이전트 계정",
      user: "개인 계정",
    },
    once: "이번만 허용",
    who: {
      workspace: "늘 허용은 워크스페이스 어드민만 할 수 있어요.",
      agent: "늘 허용은 에이전트 관리자와 워크스페이스 어드민만 할 수 있어요.",
      user: "늘 허용은 이 계정의 본인만 할 수 있어요.",
    },
    reach: {
      workspace: "이 계정을 쓰는 모든 에이전트에 적용돼요.",
      agent: "이 에이전트의 모든 세션에 적용돼요.",
      user: "이 계정을 쓰는 모든 세션에 적용돼요.",
    },
    days: (days) => `${days}일 뒤에 끝나며, 이 기간은 Google의 규칙이에요.`,
  },
  en: {
    asks: (server, account) =>
      `The MCP server ${server} asks you to confirm · ${account}`,
    account: {
      workspace: "Workspace account",
      agent: "Agent account",
      user: "Personal account",
    },
    once: "Allow this once",
    who: {
      workspace: "Only a workspace admin can always allow.",
      agent: "Only an agent admin or a workspace admin can always allow.",
      user: "Only the person this account belongs to can always allow.",
    },
    reach: {
      workspace: "It applies to every agent that uses this account.",
      agent: "It applies to every session of this agent.",
      user: "It applies to every session that uses this account.",
    },
    days: (days) => `It lasts ${days} days, which is Google's rule.`,
  },
  ja: {
    asks: (server, account) => `MCPサーバー ${server} からの確認 · ${account}`,
    account: {
      workspace: "ワークスペースのアカウント",
      agent: "エージェントのアカウント",
      user: "個人アカウント",
    },
    once: "今回だけ許可",
    who: {
      workspace: "常に許可できるのはワークスペースの管理者だけです。",
      agent:
        "常に許可できるのはエージェント管理者とワークスペースの管理者だけです。",
      user: "常に許可できるのはこのアカウントの本人だけです。",
    },
    reach: {
      workspace: "このアカウントを使うすべてのエージェントに適用されます。",
      agent: "このエージェントのすべてのセッションに適用されます。",
      user: "このアカウントを使うすべてのセッションに適用されます。",
    },
    days: (days) => `${days}日後に終わり、この期間はGoogleの規則です。`,
  },
};

const isLasting = ({ kind }: McpConfirmView["options"][number]) =>
  kind === "lasting";

/** What the server asks, in its own words, which are not trusted. */
export function confirmAsked(
  { server, message, account: { owner } }: McpConfirmView,
  locale: UserLocale,
): unknown[] {
  const copy = COPY[locale];
  return [
    {
      type: "context",
      elements: [plain(copy.asks(server, copy.account[owner]))],
    },
    { type: "section", text: plain(spelledOut(message)) },
  ];
}

/** A button for each option that allows; `pressing` is the value of its press. */
export function confirmButtons(
  { options }: McpConfirmView,
  pressing: (choice: string) => string,
  locale: UserLocale,
): unknown[] {
  const onlyOnce = options.filter(({ kind }) => kind === "once").length === 1;
  return options
    .filter(({ kind }) => kind !== "refusal")
    .map((option, index) =>
      onlyOnce && option.kind === "once"
        ? button(
            COPY[locale].once,
            SLACK_INTERACTION_ACTIONS.permissionAllow,
            pressing(option.value),
            "primary",
          )
        : button(
            spelledOut(option.label),
            `${SLACK_INTERACTION_ACTIONS.permissionAllowChoice}:${index}`,
            pressing(option.value),
          ),
    );
}

/** Under the buttons: who may give a lasting option, and what it covers. */
export function confirmLasting(
  { options, account: { owner }, lasting_days }: McpConfirmView,
  locale: UserLocale,
): unknown[] {
  if (!options.some(isLasting)) return [];
  const copy = COPY[locale];
  const said = [
    copy.who[owner],
    copy.reach[owner],
    ...(lasting_days === undefined ? [] : [copy.days(lasting_days)]),
  ];
  return [
    {
      type: "context",
      elements: [plain(said.join(locale === "ja" ? "" : " "))],
    },
  ];
}

/** The lasting option a settled request was allowed with; null for any other. */
export const lastingChoice = (
  confirm: McpConfirmView | undefined,
  choice: string | undefined,
): string | null =>
  confirm?.options.find(
    (option) => option.value === choice && isLasting(option),
  )?.label ?? null;
