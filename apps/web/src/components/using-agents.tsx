import { Link as RouterLink } from "@tanstack/react-router";
import type { UsingAgent } from "@werft-ai/contracts";
import { Link, SettingRow, SettingsSection, Text } from "@werft-ai/ui";
import { type Translate, useI18n } from "../i18n/i18n.tsx";

/** How many agents a table's cell names before it counts the rest. */
const NAMED_IN_CELL = 2;
/** The same in a dialog that takes something from them. */
const NAMED_IN_DIALOG = 10;

function AgentLink({ agent }: { readonly agent: UsingAgent }) {
  return (
    <Link asChild>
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

/** A table cell's agents. Undefined, not read or not told, shows nothing. */
export function AgentNames({
  agents,
}: {
  readonly agents: readonly UsingAgent[] | undefined;
}) {
  const { t } = useI18n();
  if (agents === undefined) return null;
  if (agents.length === 0)
    return (
      <Text as="span" variant="meta">
        {t("usingAgents.none")}
      </Text>
    );
  const more = agents.length - NAMED_IN_CELL;
  return (
    <span className="flex min-w-0 flex-wrap gap-x-2">
      {agents.slice(0, NAMED_IN_CELL).map((agent) => (
        <AgentLink key={agent.id} agent={agent} />
      ))}
      {more > 0 ? (
        <Text as="span" variant="meta">
          {t("usingAgents.more", { count: more })}
        </Text>
      ) : null}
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
  const named = all ? [] : agents;
  if (named === undefined) return null;
  return (
    <SettingsSection
      title={t("usingAgents.title")}
      rows={
        named.length === 0 ? (
          <SettingRow title={t(all ? "usingAgents.all" : "usingAgents.none")} />
        ) : (
          named.map((agent) => (
            <SettingRow key={agent.id} title={<AgentLink agent={agent} />} />
          ))
        )
      }
    />
  );
}

const SAID = {
  losing: {
    none: "usingAgents.losingNone",
    all: "usingAgents.losing",
    more: "usingAgents.losingMore",
  },
  affected: {
    none: "usingAgents.affectedNone",
    all: "usingAgents.affected",
    more: "usingAgents.affectedMore",
  },
} as const;

/**
 * Which agents lose what a dialog is about to take away; `affected` when some
 * of them keep another way to it.
 */
export function losingText(
  t: Translate,
  agents: readonly UsingAgent[],
  said: keyof typeof SAID = "losing",
): string {
  const keys = SAID[said];
  if (agents.length === 0) return t(keys.none);
  const names = agents
    .slice(0, NAMED_IN_DIALOG)
    .map((agent) => agent.name)
    .join(", ");
  const more = agents.length - NAMED_IN_DIALOG;
  return more > 0
    ? t(keys.more, { names, count: more })
    : t(keys.all, { names });
}
