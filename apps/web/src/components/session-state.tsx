import type { SessionSummary } from "@werft-ai/contracts";
import { sessionState } from "@werft-ai/react/components";
import { StatusText } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { Dot } from "./agent-state.tsx";

type Shown = Parameters<typeof sessionState>[0];

/** Closed, stopped or failed: nothing more happens in it on its own. */
export function sessionEnded(
  session: Pick<SessionSummary, "status" | "admission_state">,
): boolean {
  return (
    session.admission_state === "closed" ||
    session.status === "stopped" ||
    session.status === "failed"
  );
}

export function SessionStateText({
  session,
  className,
}: {
  readonly session: Shown;
  readonly className?: string;
}) {
  const { t } = useI18n();
  const { dot, label } = sessionState(session);
  return (
    <StatusText status={dot} className={className}>
      {t(label ?? "shell.statusUnknown")}
    </StatusText>
  );
}

/** The same state where only the dot has room. */
export function SessionStateDot({ session }: { readonly session: Shown }) {
  const { t } = useI18n();
  const { dot, label } = sessionState(session);
  return <Dot status={dot}>{t(label ?? "shell.statusUnknown")}</Dot>;
}
