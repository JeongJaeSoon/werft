import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Assistant } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  AppNavItem,
  Badge,
  cn,
  StatusText,
  TableCell,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { ChevronRight, CircleUser, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { assistantQuery } from "../api/assistant.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { Dash } from "./agent-columns.tsx";
import { TABLE_ROW_LINK } from "./row-link.ts";

/** The assistant as the signed-in person has it: null while there is none they may use. */
export function useMyAssistant(): Assistant | null {
  const { client } = useWerft();
  const assistant = useQuery(assistantQuery(client)).data?.assistant;
  return assistant?.usable && assistant.ready ? assistant : null;
}

/** The person's own assistant, right under their inbox. */
export function AssistantNavItem({
  onNavigate,
}: {
  readonly onNavigate: () => void;
}): ReactNode {
  const { t } = useI18n();
  const assistant = useMyAssistant();
  if (assistant === null) return null;
  return (
    <AppNavItem
      icon={<CircleUser aria-hidden="true" />}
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
        to="/dm/$agentId"
        params={{ agentId: assistant.id }}
        activeOptions={{ includeSearch: false }}
        onClick={onNavigate}
      >
        {t("assistant.mine")}
      </Link>
    </AppNavItem>
  );
}

/** On a phone, which has no sidebar: the way to it, over the agents. */
export function AssistantPhoneRow(): ReactNode {
  const { t } = useI18n();
  const assistant = useMyAssistant();
  if (assistant === null) return null;
  return (
    <Link
      to="/dm/$agentId"
      params={{ agentId: assistant.id }}
      data-slot="assistant-row"
      className="flex min-h-14 min-w-0 items-center gap-3 rounded-card bg-card px-3 py-2.5 text-foreground no-underline shadow-card hover:bg-hover md:hidden"
    >
      <AgentFace agent={assistant} size="lg" />
      <span className="flex min-w-0 grow flex-col">
        <Text as="span" weight="medium">
          {t("assistant.mine")}
        </Text>
        <Text as="span" variant="sub">
          {t("assistant.aboutPhone")}
        </Text>
      </span>
      <ChevronRight
        aria-hidden="true"
        strokeWidth={1.5}
        className="size-4 flex-none text-subtle-foreground"
      />
    </Link>
  );
}

/**
 * The assistant as an owner's list of every agent shows it: null while it is
 * not turned on, undefined where the list has no row for it.
 */
export function useListedAssistant(): Assistant | null | undefined {
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  const read = useQuery({ ...assistantQuery(client), enabled: manages });
  return manages ? read.data?.assistant : undefined;
}

/**
 * The assistant over the agents an owner lists, on or not: the API lists it
 * among none of them. It leads to where it is turned on and set.
 */
export function AssistantTableRow({
  assistant,
  cost,
}: {
  readonly assistant: Assistant | null;
  readonly cost: ReactNode;
}): ReactNode {
  const { t } = useI18n();
  const state = <AssistantState assistant={assistant} />;
  return (
    <TableRow data-slot="assistant-row" className="relative cursor-pointer">
      <TableCell
        lead={assistant ? <AgentFace agent={assistant} /> : undefined}
        summary={state}
      >
        <Link
          to="/agents/assistant"
          className={cn(
            "font-medium text-foreground underline-offset-2 hover:underline",
            TABLE_ROW_LINK,
          )}
        >
          {t("assistant.name")}
        </Link>
      </TableCell>
      <TableCell className="text-subtle-foreground">
        {t("assistant.listed")}
      </TableCell>
      <TableCell variant="nowrap">{state}</TableCell>
      <TableCell variant="nowrap">
        <Dash />
      </TableCell>
      <TableCell>
        <Dash />
      </TableCell>
      <TableCell variant="nowrap">
        {assistant?.settings ? (
          <Badge variant="mono">{assistant.settings.model}</Badge>
        ) : (
          <Dash />
        )}
      </TableCell>
      <TableCell variant="nowrap">
        <Dash />
      </TableCell>
      <TableCell variant="numeric" keepOnTablet>
        {cost}
      </TableCell>
    </TableRow>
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
