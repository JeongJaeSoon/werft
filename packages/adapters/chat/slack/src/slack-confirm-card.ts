import {
  type McpConfirmView,
  SLACK_INTERACTION_ACTIONS,
  spelledOut,
  type UserLocale,
} from "@werft-ai/contracts";
import { BUTTON_TEXT_MAX, button, plain } from "./slack-prompts.ts";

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
      unknown: string;
      cut: string;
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
      workspace: "늘 허용은 워크스페이스 오너만 할 수 있습니다.",
      agent: "늘 허용은 에이전트 관리자와 워크스페이스 오너만 할 수 있습니다.",
      user: "늘 허용은 이 계정의 본인만 할 수 있습니다.",
    },
    reach: {
      workspace: "이 계정을 쓰는 모든 에이전트에 적용됩니다.",
      agent: "이 에이전트의 모든 세션에 적용됩니다.",
      user: "이 계정을 쓰는 모든 세션에 적용됩니다.",
    },
    days: (days) => `${days}일 뒤에 끝나며, 이 기간은 Google의 규칙입니다.`,
    unknown:
      "이 서버의 선택지는 한 번만 허용하는지 알 수 없어 모두 늘 허용으로 봅니다.",
    cut: "여기서는 글이 잘렸습니다. 전체는 웹에서 볼 수 있습니다.",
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
      workspace: "Only a workspace owner can always allow.",
      agent: "Only an agent manager or a workspace owner can always allow.",
      user: "Only the person this account belongs to can always allow.",
    },
    reach: {
      workspace: "It applies to every agent that uses this account.",
      agent: "It applies to every session of this agent.",
      user: "It applies to every session that uses this account.",
    },
    days: (days) => `It lasts ${days} days, which is Google's rule.`,
    unknown:
      "Werft cannot tell whether an option of this server is for one call only, so it treats each as always allowing.",
    cut: "The text is cut here. The web shows all of it.",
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
      workspace: "常に許可できるのはワークスペースオーナーだけです。",
      agent:
        "常に許可できるのはエージェント管理者とワークスペースオーナーだけです。",
      user: "常に許可できるのはこのアカウントの本人だけです。",
    },
    reach: {
      workspace: "このアカウントを使うすべてのエージェントに適用されます。",
      agent: "このエージェントのすべてのセッションに適用されます。",
      user: "このアカウントを使うすべてのセッションに適用されます。",
    },
    days: (days) => `${days}日後に終わり、この期間はGoogleの規則です。`,
    unknown:
      "このサーバーの選択肢は今回だけの許可かどうか分からないため、すべて常に許可として扱います。",
    cut: "ここでは文が途中で切れています。全文はWebで確認できます。",
  },
};

const isLasting = ({ kind }: McpConfirmView["options"][number]) =>
  kind === "lasting";

const context = (text: string) => ({
  type: "context",
  elements: [plain(text)],
});

/** The options with a button each, by the label on it. */
function offered({ options }: McpConfirmView, locale: UserLocale) {
  const onlyOnce = options.filter(({ kind }) => kind === "once").length === 1;
  return options
    .filter(({ kind }) => kind !== "refusal")
    .map(({ value, label, kind }) => {
      const isPlainAllow = onlyOnce && kind === "once";
      return {
        value,
        isPlainAllow,
        label: isPlainAllow ? COPY[locale].once : spelledOut(label),
      };
    });
}

/** What the server asks, in its own words, which are not trusted. */
export function confirmAsked(
  confirm: McpConfirmView,
  locale: UserLocale,
): unknown[] {
  const { server, account } = confirm;
  const copy = COPY[locale];
  const message = spelledOut(confirm.message);
  const isCut =
    plain(message).text !== message ||
    offered(confirm, locale).some(
      ({ label }) => plain(label, BUTTON_TEXT_MAX).text !== label,
    );
  return [
    context(copy.asks(server, copy.account[account.owner])),
    { type: "section", text: plain(message) },
    ...(isCut ? [context(copy.cut)] : []),
  ];
}

/** A button for each option that allows; `pressing` is the value of its press. */
export function confirmButtons(
  confirm: McpConfirmView,
  pressing: (choice: string) => string,
  locale: UserLocale,
): unknown[] {
  return offered(confirm, locale).map(
    ({ value, label, isPlainAllow }, index) =>
      isPlainAllow
        ? button(
            label,
            SLACK_INTERACTION_ACTIONS.permissionAllow,
            pressing(value),
            "primary",
          )
        : button(
            label,
            `${SLACK_INTERACTION_ACTIONS.permissionAllowChoice}:${index}`,
            pressing(value),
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
    // Known only of Google's, the one server whose options are.
    ...(lasting_days === undefined ? [copy.unknown] : []),
    copy.who[owner],
    copy.reach[owner],
    ...(lasting_days === undefined ? [] : [copy.days(lasting_days)]),
  ];
  return [context(said.join(locale === "ja" ? "" : " "))];
}

/** The lasting option a settled request was allowed with; null for any other. */
export const lastingChoice = (
  confirm: McpConfirmView | undefined,
  choice: string | undefined,
): string | null =>
  confirm?.options.find(
    (option) => option.value === choice && isLasting(option),
  )?.label ?? null;
