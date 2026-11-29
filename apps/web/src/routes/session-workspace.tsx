import type { SessionDetail } from "@werft-ai/contracts";
import { Alert, formatTableDateTime, Text } from "@werft-ai/ui";
import { Archive } from "lucide-react";
import { useI18n } from "../i18n/i18n.tsx";

/** Until when a closed session's workspace is kept; nothing once it is not. */
export function SessionWorkspaceRetention({
  session,
}: {
  readonly session: SessionDetail;
}) {
  const { t, locale } = useI18n();
  const until = session.workspace_retained_until;
  if (
    session.admission_state !== "closed" ||
    !until ||
    Date.parse(until) <= Date.now()
  ) {
    return null;
  }
  return (
    <Alert asChild icon={<Archive strokeWidth={1.5} />}>
      <section aria-label={t("session.workspaceRetainedTitle")}>
        <Text as="p" className="m-0 text-foreground">
          {t("session.workspaceRetained", {
            at: formatTableDateTime(until, locale),
          })}
        </Text>
      </section>
    </Alert>
  );
}
