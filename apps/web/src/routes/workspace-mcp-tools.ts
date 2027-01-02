import type { Translate } from "../i18n/i18n.tsx";

/** Those of a server's tools an account connected now is listed. */
export const usableTools = <
  Tool extends { readonly unavailable?: true | undefined },
>(
  tools: readonly Tool[],
) => tools.filter((tool) => !tool.unavailable);

/** Why a tool is not as usable as its permission says. */
export const toolNotes = (
  t: Translate,
  tool: {
    readonly unavailable?: true | undefined;
    readonly agent_account_only?: true | undefined;
  },
): string[] => [
  ...(tool.unavailable ? [t("workspaceMcp.toolRules.unavailable")] : []),
  ...(tool.agent_account_only
    ? [t("workspaceMcp.toolRules.agentAccountOnly")]
    : []),
];
