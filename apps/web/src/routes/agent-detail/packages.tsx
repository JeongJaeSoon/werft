import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { AgentDetail } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { RowList, Section, SettingRow, Switch, Text } from "@werft-ai/ui";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useMe, useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { SECTION_BODY } from "../../components/section-body.ts";
import { useI18n } from "../../i18n/i18n.tsx";

/** The agent's switch on the public package registries its sessions reach. */
export function AgentPackages({ detail }: { readonly detail: AgentDetail }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const manages = useManagesAgent();
  const queryClient = useQueryClient();
  const newAgentsOn = useMe()?.workspace?.settings.new_agent_packages ?? false;
  const { id, packages_enabled: on } = detail.agent;
  const toggle = useMutation<unknown, ApiError, boolean>({
    mutationFn: (next) =>
      unwrap(
        client.PATCH("/v1/agents/{id}", {
          params: { path: { id } },
          body: { packages_enabled: next },
        }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agent(id),
      });
      await queryClient.invalidateQueries(agentListsFilter(client));
    },
  });
  const title = t("agent.packages.title");
  return (
    <Section title={title} description={t("agent.packages.description")}>
      <div className={SECTION_BODY}>
        <RowList variant="joined" aria-label={title}>
          <SettingRow
            title={t("agent.packages.switch")}
            description={t(
              newAgentsOn
                ? "agent.packages.newDefault.on"
                : "agent.packages.newDefault.off",
            )}
            status={
              <Text as="span" variant="sub">
                {t(on ? "agent.packages.on" : "agent.packages.off")}
              </Text>
            }
            control={
              <Switch
                checked={on}
                disabled={!manages}
                aria-disabled={toggle.isPending || undefined}
                onCheckedChange={(next) => {
                  if (!toggle.isPending) toggle.mutate(next);
                }}
              />
            }
          />
        </RowList>
        {toggle.error ? (
          <Text as="p" variant="sub" role="alert">
            {agentRefusal(t, toggle.error, role)}
          </Text>
        ) : null}
      </div>
    </Section>
  );
}
