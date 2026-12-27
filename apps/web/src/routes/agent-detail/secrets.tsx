import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  Agent,
  EgressDenialSummary,
  ListEgressDenialSummariesResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  EmptyState,
  MoreLink,
  RowAction,
  SettingsSection,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useHasPermission } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { StatusScreen } from "../../components/status-screen.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { addressOf } from "../egress-allow-requests-data.ts";
import { blockedOver } from "../network-access-rules.tsx";
import { SecretRequests } from "../secret-requests.tsx";
import {
  type AgentSecret,
  sameAddress,
  sameNames,
  secretName,
  useAgentSecrets,
  withoutValue,
} from "../secrets-data.ts";
import { useSecretDialogs } from "../secrets-dialogs.tsx";
import { type SecretRow, SecretsTable } from "../secrets-table.tsx";
import { useAgentDestinations } from "./egress.tsx";
import {
  AllowRefused,
  AskToAllow,
  RequestState,
  useAgentRequests,
} from "./egress-request.tsx";

/** The addresses that do not let a value there is through, but could. */
const heldBack = (secret: AgentSecret) =>
  withoutValue(secret) || secret.overridden
    ? []
    : secret.hosts.filter(({ open, unused }) => !open && !unused);

/** What stands in the place of the list for someone who may not read it. */
export function HiddenSecrets() {
  const { t } = useI18n();
  return (
    <SettingsSection title={t("secrets.title")}>
      <Text variant="sub">{t("secrets.onlyManagers")}</Text>
    </SettingsSection>
  );
}

export function AgentSecrets({ agent }: { readonly agent: Agent }) {
  const { t } = useI18n();
  const managesWorkspace = useHasPermission("workspace.manage");
  const listed = useAgentSecrets(agent.id);
  const destinations = useAgentDestinations(agent.id);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const secrets = listed.data?.connections ?? [];
  const own = secrets.filter(({ level }) => level === "agent");
  const workspace = secrets.filter(({ level }) => level === "workspace");
  const { addButton, change, dialogs } = useSecretDialogs({
    owner: agent,
    own,
    workspace,
    addresses: destinations.data?.items,
    onOutcome: setOutcome,
  });
  const refused = useRefused(
    agent.id,
    secrets.some((secret) => heldBack(secret).length > 0),
  );
  const asked = useAgentRequests(agent.id);
  const title = t("secrets.title");
  if (listed.isPending)
    return (
      <SettingsSection title={title}>
        <StatusScreen kind="loading" />
      </SettingsSection>
    );
  if (listed.isError)
    return (
      <SettingsSection title={title}>
        <LoadFailure
          error={listed.error}
          onRetry={() => void listed.refetch()}
        />
      </SettingsSection>
    );

  /** One address nothing opens yet: what to do about it, and the button for that. */
  const stuck = (address: { host: string; port: number }) => {
    const key = addressOf(address.host, address.port);
    const line = refused.data?.find((one) => sameAddress(one, address));
    const latest = asked?.get(key);
    // Allowed once and shut again since, it may be asked for once more.
    const request = latest?.state === "allowed" ? undefined : latest;
    if (
      blockedOver(
        { agent_id: agent.id, ...address },
        destinations.data?.items ?? [],
      )
    )
      return { note: t("networkAccess.block.noRequest"), action: null };
    if (managesWorkspace)
      return {
        note: t("secrets.blocked.allow"),
        action: (
          <AllowRefused
            key={key}
            agentId={agent.id}
            line={{ ...address, methods: line?.methods }}
            request={request}
            onOutcome={setOutcome}
          />
        ),
      };
    const note =
      request?.state === "open"
        ? "secrets.blocked.asked"
        : refused.isError
          ? "secrets.blocked.unchecked"
          : line === undefined && refused.isSuccess
            ? "secrets.blocked.noRecord"
            : "secrets.blocked.ask";
    return {
      note: (
        <>
          {t(note)} {request && <RequestState request={request} />}
        </>
      ),
      action:
        line === undefined ? null : (
          <AskToAllow
            key={key}
            agentId={agent.id}
            host={address.host}
            port={address.port}
            request={request}
            onOutcome={setOutcome}
          />
        ),
    };
  };
  const ownRow = (secret: AgentSecret): SecretRow => {
    const blocked = heldBack(secret).map(({ host, port }) =>
      stuck({ host, port }),
    );
    return {
      secret,
      tag: workspace.some((other) => sameNames(other, secret))
        ? t("secrets.tag.overrides")
        : undefined,
      state:
        blocked.length > 0
          ? { label: t("secrets.tag.blocked"), variant: "amber" }
          : undefined,
      notes: blocked.map(({ note }) => note),
      actions: (
        <span className="flex flex-wrap justify-end gap-2 md:flex-nowrap">
          {blocked.map(({ action }) => action)}
          <RowAction
            aria-label={t("secrets.change.for", { name: secretName(secret) })}
            onClick={(event) => change(secret, event.currentTarget)}
          >
            {t("secrets.change")}
          </RowAction>
        </span>
      ),
    };
  };
  const workspaceRow = (secret: AgentSecret): SecretRow => {
    // It opens its addresses itself, so a block holds it back, or else that
    // the address is a model connection's, which an allow of its own opens.
    const blocked = heldBack(secret).map(({ host, port }) =>
      destinations.data === undefined ||
      blockedOver({ agent_id: agent.id, host, port }, destinations.data.items)
        ? { note: t("secrets.blocked.workspace"), action: null }
        : stuck({ host, port }),
    );
    return {
      secret,
      tag: t("secrets.tag.workspace"),
      state: secret.overridden
        ? { label: t("secrets.tag.unused"), variant: "gray" }
        : blocked.length > 0
          ? { label: t("secrets.tag.blocked"), variant: "amber" }
          : undefined,
      notes: blocked.map(({ note }) => note),
      actions: blocked.some(({ action }) => action !== null) ? (
        <span className="flex flex-wrap justify-end gap-2 md:flex-nowrap">
          {blocked.map(({ action }) => action)}
        </span>
      ) : undefined,
    };
  };

  return (
    <>
      <SettingsSection
        title={title}
        description={t("secrets.agent.description")}
        actions={addButton("outline")}
      >
        <OutcomeLine outcome={outcome} live />
        {secrets.length === 0 ? (
          <EmptyState framed size="sm" title={t("secrets.empty.agent")} />
        ) : (
          <SecretsTable
            rows={[...own.map(ownRow), ...workspace.map(workspaceRow)]}
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text variant="meta">{t("secrets.workspaceValues")}</Text>
          {managesWorkspace ? (
            <MoreLink asChild>
              <Link to="/settings/workspace/secrets">
                {t("secrets.workspaceValues.go")}
              </Link>
            </MoreLink>
          ) : null}
        </div>
        {dialogs}
      </SettingsSection>
      <SecretRequests agentId={agent.id} secrets={secrets} />
    </>
  );
}

/**
 * Every address the agent was refused at: only those can be asked for. Read
 * to its end, so an old refusal is not taken for none.
 */
function useRefused(agentId: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({
    queryKey: scopedKey(client, "agent-egress-denials", agentId, "all"),
    queryFn: async () => {
      const lines: EgressDenialSummary[] = [];
      let cursor: string | null = null;
      do {
        const page = (await unwrap(
          client.GET("/v1/agents/{id}/egress-denials", {
            params: {
              path: { id: agentId },
              query: { limit: 100, ...(cursor ? { cursor } : {}) },
            },
          }),
        )) as ListEgressDenialSummariesResponse;
        lines.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return lines;
    },
    enabled,
    retry: false,
  });
}
