import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import type { Assistant } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  AppNavItem,
  buttonVariants,
  PhoneHeaderButton,
  StatusText,
} from "@werft-ai/ui";
import { LifeBuoy, Lock, Settings } from "lucide-react";
import type { ReactNode } from "react";
import { assistantQuery } from "../api/assistant.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";

const talkable = (assistant: Assistant | null | undefined) =>
  assistant?.usable && assistant.ready ? assistant : null;

/** The assistant as the signed-in person has it: null while there is none they may use. */
export function useMyAssistant(): Assistant | null {
  const { client } = useWerft();
  return talkable(useQuery(assistantQuery(client)).data?.assistant);
}

/**
 * Where "My assistant" leads: the person's talk with it, or, while it cannot
 * be talked to, its settings for whoever may set it. Null for anyone else.
 */
export function useAssistantLink() {
  const { client } = useWerft();
  const sets = useHasPermission("workspace.manage");
  const read = useQuery(assistantQuery(client)).data;
  const mine = talkable(read?.assistant);
  if (mine)
    return { to: "/dm/$agentId", params: { agentId: mine.id } } as const;
  return sets && read ? ({ to: "/agents/assistant" } as const) : null;
}

/** The pages of the person's assistant: their talk with it and its settings. */
export const isAssistantPath = (
  pathname: string,
  assistantId: string | undefined,
): boolean =>
  /^\/agents\/assistant\/?$/.test(pathname) ||
  (assistantId !== undefined &&
    pathname.replace(/\/$/, "") === `/dm/${assistantId}`);

/** The person's own assistant, right under their inbox. */
export function AssistantNavItem({
  onNavigate,
}: {
  readonly onNavigate: () => void;
}): ReactNode {
  const { t } = useI18n();
  const link = useAssistantLink();
  const mine = useMyAssistant();
  const here = useRouterState({
    select: (state) => isAssistantPath(state.location.pathname, mine?.id),
  });
  if (link === null) return null;
  return (
    <AppNavItem
      icon={<LifeBuoy aria-hidden="true" />}
      end={
        <Lock
          aria-hidden="true"
          strokeWidth={1.5}
          className="size-3.5 text-subtle-foreground"
        />
      }
      asChild={true}
    >
      <Link
        {...link}
        activeOptions={{ includeSearch: false }}
        aria-current={here ? "page" : undefined}
        onClick={onNavigate}
      >
        {t("assistant.mine")}
      </Link>
    </AppNavItem>
  );
}

/** From the talk to the settings, for whoever may set it. */
export function AssistantGear({
  phone = false,
}: {
  /** On a phone's header line. */
  readonly phone?: boolean;
}): ReactNode {
  const { t } = useI18n();
  if (!useHasPermission("workspace.manage")) return null;
  const link = (className?: string) => (
    <Link
      to="/agents/assistant"
      aria-label={t("assistant.settings")}
      title={t("assistant.settings")}
      className={className}
    >
      <Settings aria-hidden="true" strokeWidth={1.5} />
    </Link>
  );
  return phone ? (
    <PhoneHeaderButton asChild={true}>{link()}</PhoneHeaderButton>
  ) : (
    link(buttonVariants({ variant: "ghost", size: "icon-sm" }))
  );
}

/** Whether it is on, and what keeps it from working when it is. */
export function AssistantState({
  assistant,
}: {
  readonly assistant: Assistant | null;
}): ReactNode {
  const { t } = useI18n();
  if (assistant === null)
    return <StatusText status="idle">{t("assistant.state.off")}</StatusText>;
  if (assistant.emergency_stop)
    return <StatusText status="failed">{t("agent.estop.status")}</StatusText>;
  if (!assistant.ready)
    return (
      <StatusText status="failed">{t("assistant.state.notReady")}</StatusText>
    );
  if (assistant.awaiting_budget)
    return <StatusText status="wait">{t("budgetZero.state")}</StatusText>;
  return <StatusText status="done">{t("agents.status.on")}</StatusText>;
}
