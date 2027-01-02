import type { WorkspaceMcpServer } from "@werft-ai/contracts";
import { Badge } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

const TONE = { none: "gray", active: "green", needs_reauth: "amber" } as const;

/** Whether an account stands on a server, beside the name of the part on it. */
export function McpStateBadge({
  state,
}: {
  readonly state: WorkspaceMcpServer["connection"]["state"];
}) {
  const { t } = useI18n();
  return (
    <Badge variant={TONE[state]}>{t(`workspaceMcp.state.${state}`)}</Badge>
  );
}
