import { Link as RouterLink } from "@tanstack/react-router";
import type { UsingAgent } from "@werft-ai/contracts";
import {
  Link,
  RowLink,
  RowListItem,
  SettingRow,
  SettingsSection,
} from "@werft-ai/ui";
import { Fragment } from "react";
import { type Translate, useI18n } from "../i18n/i18n.tsx";

/** How many agents a table's cell names before it counts the rest. */
const NAMED_IN_CELL = 2;
/** The same in a dialog that takes something from them. */
const NAMED_IN_DIALOG = 10;

function AgentLink({ agent }: { readonly agent: UsingAgent }) {
  return (
    <Link asChild variant="table" className="font-normal text-inherit">
      <RouterLink
        to="/agents/$id"
        params={{ id: agent.id }}
        className="wrap-anywhere"
      >
        {agent.name}
      </RouterLink>
    </Link>
  );
}

/**
 * A table cell's agents. Undefined, not read or not told, shows nothing. In a
 * phone's one line of facts (`short`) three or more go by the first's name.
 */
export function AgentNames({
  agents,
  short = false,
}: {
  readonly agents: readonly UsingAgent[] | undefined;
  readonly short?: boolean;
}) {
  const { t } = useI18n();
  if (agents === undefined) return null;
  if (agents.length === 0) return "—";
  const named = short && agents.length > NAMED_IN_CELL ? 1 : NAMED_IN_CELL;
  const more = agents.length - named;
  return (
    <span className="min-w-0">
      {agents.slice(0, named).map((agent, at) => (
        <Fragment key={agent.id}>
          {at === 0 ? null : ", "}
          <AgentLink agent={agent} />
        </Fragment>
      ))}
      {more > 0 ? ` ${t("usingAgents.more", { count: more })}` : null}
    </span>
  );
}

/** A detail page's section naming every one of them. */
export function UsingAgentsSection({
  agents,
  all = false,
}: {
  readonly agents: readonly UsingAgent[] | undefined;
  /** Every agent uses it, whatever `agents` names. */
  readonly all?: boolean;
}) {
  const { t } = useI18n();
  if (!all && agents === undefined) return null;
  return (
    <SettingsSection
      title={t("usingAgents.title")}
      rows={
        all || agents === undefined ? (
          <SettingRow title={t("usingAgents.all")} />
        ) : (
          <UsingAgentRows agents={agents} />
        )
      }
    />
  );
}

/** Its rows, for a page with sections of its own kind. */
export function UsingAgentRows({
  agents,
}: {
  readonly agents: readonly UsingAgent[];
}) {
  const { t } = useI18n();
  return agents.length === 0 ? (
    <SettingRow title={t("usingAgents.none")} />
  ) : (
    agents.map((agent) => (
      <RowListItem key={agent.id} opens>
        <RowLink inset>
          <RouterLink
            to="/agents/$id"
            params={{ id: agent.id }}
            className="min-w-0 text-control text-foreground leading-5 no-underline wrap-anywhere"
          >
            {agent.name}
          </RouterLink>
        </RowLink>
      </RowListItem>
    ))
  );
}

/** Which agents lose what a dialog is about to take away. */
export function losingText(
  t: Translate,
  agents: readonly UsingAgent[],
): string {
  if (agents.length === 0) return t("usingAgents.losingNone");
  const names = agents
    .slice(0, NAMED_IN_DIALOG)
    .map((agent) => agent.name)
    .join(", ");
  const more = agents.length - NAMED_IN_DIALOG;
  return more > 0
    ? t("usingAgents.losingMore", { names, count: more })
    : t("usingAgents.losing", { names });
}
