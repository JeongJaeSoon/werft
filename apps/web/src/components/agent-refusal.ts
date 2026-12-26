import type { ApiError } from "@werft-ai/client";
import { refusalText } from "../auth/guard.tsx";
import { errorKey, type Translate } from "../i18n/i18n.tsx";
import { budgetZeroRefusal } from "./budget-zero.tsx";
import { reasonCode } from "./refusal.ts";

// The settings check's model refusal (release-ids.ts), as "<field>: <message>".
const MODEL_REFUSAL =
  /^card\.model: model (.+) is not a model of connection (.+)$/;
const JUDGMENT_MODEL_REFUSAL =
  /^card\.judgment_model: model (.+) is not a model of connection (.+)$/;

// The issue code of an MCP name in the removed card.capabilities.forbidden
// (packages/contracts card-forbidden.ts); web imports no contracts value.
const FORBIDDEN_MCP_ISSUE = "card_forbidden_mcp";

const namesIssue = (error: ApiError, code: string) =>
  error.code === "BAD_REQUEST" &&
  (
    (error.details as { issues?: { code?: unknown }[] } | null)?.issues ?? []
  ).some((issue) => issue.code === code);

/**
 * What a refused agent action says: a 403 in the words of the disabled
 * button, a model mismatch in our words, any other capability the connection
 * does not have with the server's reason.
 */
export function agentRefusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
): string {
  if (error.code === "FORBIDDEN")
    return refusalText(t, error, "agent.manage", role);
  // Only making an agent answers this: its slug is taken.
  if (error.code === "ALREADY_EXISTS") return t("agents.slugTaken");
  if (reasonCode(error) === "agent_budget_zero") return budgetZeroRefusal(t);
  const model =
    error.code === "UNSUPPORTED_CAPABILITY"
      ? MODEL_REFUSAL.exec(error.message)
      : null;
  if (model)
    return t("agent.settingsHistory.modelRefused", {
      card: model[1] ?? "",
      connection: model[2] ?? "",
    });
  const judgment =
    error.code === "UNSUPPORTED_CAPABILITY"
      ? JUDGMENT_MODEL_REFUSAL.exec(error.message)
      : null;
  if (judgment)
    return t("agent.settingsHistory.judgmentModelRefused", {
      model: judgment[1] ?? "",
      connection: judgment[2] ?? "",
    });
  if (namesIssue(error, FORBIDDEN_MCP_ISSUE))
    return t("agentCard.forbiddenMcp");
  if (error.code === "UNSUPPORTED_CAPABILITY")
    return `${t("agentCard.unsupportedCapability")} ${error.message}`;
  if (error.code === "BAD_REQUEST")
    return `${t(errorKey(error.code))} ${error.message}`;
  return t(errorKey(error.code));
}
