import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  FieldError,
  RowList,
  Section,
  SettingRow,
  Switch,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { SECTION_BODY } from "../../components/section-body.ts";
import { useI18n } from "../../i18n/i18n.tsx";

/**
 * Whether the agent's own MCP account is used in every public channel no one
 * set apart, later ones too. The server leaves out channels shared with
 * another organization and channels where a guest is or may be.
 */
export function AgentAccountChannels({
  agent,
  manages,
}: {
  readonly agent: Agent;
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState("");
  const save = useMutation<unknown, ApiError, boolean>({
    onMutate: () => setNotice(""),
    mutationFn: (next) =>
      unwrap(
        client.PATCH("/v1/agents/{id}", {
          params: { path: { id: agent.id } },
          body: { agent_account_public_channels: next },
        }),
      ),
    onSuccess: async () => {
      // The agent's key covers its channels, whose switches follow this one.
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agent(agent.id),
      });
      await queryClient.invalidateQueries(agentListsFilter(client));
      setNotice(t("agentAccountChannels.saved"));
    },
  });
  const on = agent.agent_account_public_channels;
  // An older server has no such setting and would refuse one in a save.
  if (on === undefined) return null;
  const label = t("agentAccountChannels.label");
  const value = (
    <Text as="span" variant="sub">
      {t(on ? "agentAccountChannels.on" : "agentAccountChannels.off")}
    </Text>
  );
  return (
    <Section title={t("agentAccountChannels.title")}>
      <div className={SECTION_BODY}>
        <RowList variant="joined" aria-label={t("agentAccountChannels.title")}>
          <SettingRow
            title={label}
            description={t("agentAccountChannels.hint")}
            // The status column hides below sm; without the switch the value
            // has to stay in the text column.
            status={manages ? value : null}
            meta={
              <>
                {manages ? null : value}
                {save.error ? (
                  <FieldError>{agentRefusal(t, save.error, role)}</FieldError>
                ) : null}
                <output
                  aria-live="polite"
                  className={notice ? "text-control" : "sr-only"}
                >
                  {notice}
                </output>
              </>
            }
            control={
              manages ? (
                <Switch
                  aria-label={label}
                  checked={on}
                  aria-disabled={save.isPending || undefined}
                  onCheckedChange={(next) => {
                    if (!save.isPending) save.mutate(next);
                  }}
                />
              ) : null
            }
          />
        </RowList>
      </div>
    </Section>
  );
}
