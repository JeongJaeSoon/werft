import type {
  AgentGitHubPushBlock,
  AgentGitHubResponse,
} from "@werft-ai/contracts";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { useAgentManagerNames } from "../../components/agent-manager-names.ts";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";

const REASON = {
  approval_retired: "agentGitHub.push.reason.approval_retired",
  set_to_deny: "agentGitHub.push.reason.set_to_deny",
  unknown: "agentGitHub.push.reason.unknown",
} as const satisfies Record<AgentGitHubPushBlock | "unknown", MessageKey>;

/** Why the agent's pushes are blocked, and the way out: the button, or whom to ask. */
export function PushBlockNotice({
  agentId,
  reason,
  onUnblock,
  children,
}: {
  readonly agentId: string;
  /** Null when the server cannot tell; one from before it says nothing. */
  readonly reason: AgentGitHubResponse["push_block_reason"];
  /** Null while the agent's settings cannot be saved. */
  readonly onUnblock: (() => void) | null;
  /** Why the last try was refused. */
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const manages = useManagesAgent();
  const names = useAgentManagerNames(agentId);
  const wayOut = () => {
    if (onUnblock) return t("agentGitHub.push.who");
    if (manages) return t("agentGitHub.push.turnOnFirst");
    return names
      ? t("agentGitHub.push.ask", { names })
      : t("agentGitHub.push.askUnnamed");
  };
  return (
    <Alert variant="amber">
      <AlertTitle>{t("agentGitHub.push.blocked")}</AlertTitle>
      {reason === undefined ? null : (
        <AlertDescription>{t(REASON[reason ?? "unknown"])}</AlertDescription>
      )}
      <AlertDescription>
        {wayOut()}
        {children}
      </AlertDescription>
      {onUnblock ? (
        <AlertActions>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-haspopup="dialog"
            onClick={onUnblock}
          >
            {t("agentGitHub.push.unblock")}
          </Button>
        </AlertActions>
      ) : null}
    </Alert>
  );
}
