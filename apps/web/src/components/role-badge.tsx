import type { WorkspaceRole } from "@werft-ai/contracts";
import { Badge } from "@werft-ai/ui";
import { roleLabel } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/** A workspace role as a grey pill: a kind, not a state. */
export function RoleBadge({ role }: { readonly role: WorkspaceRole }) {
  const { t } = useI18n();
  return (
    <Badge variant="gray" data-role={role}>
      {roleLabel(t, role)}
    </Badge>
  );
}
