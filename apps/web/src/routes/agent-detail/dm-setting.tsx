import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { FieldError, RowList, SettingRow, Switch, Text } from "@werft-ai/ui";
import { useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { useI18n } from "../../i18n/i18n.tsx";

/**
 * The agent's one-to-one conversations, on the web and in Slack DMs alike.
 * Everyone reads whether they are on; only those who manage the agent get
 * the switch, and the server refuses anyone else.
 */
export function DmSetting({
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
        client.PUT("/v1/agents/{id}/dm/settings", {
          params: { path: { id: agent.id } },
          body: { dm_enabled: next },
        }),
      ),
    onSuccess: async () => {
      // The agent's key covers its Slack DM binding, which takes the same mode.
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agent(agent.id),
      });
      await queryClient.invalidateQueries(agentListsFilter(client));
      setNotice(t("agent.conversations.dm.saved"));
    },
  });
  const title = t("agent.conversations.dm.title");
  return (
    <RowList variant="joined" aria-label={title}>
      <SettingRow
        title={title}
        description={t("agent.conversations.dm.hint")}
        status={
          <Text as="span" variant="sub">
            {t(
              agent.dm_enabled
                ? "agent.conversations.dm.on"
                : "agent.conversations.dm.off",
            )}
          </Text>
        }
        meta={
          <>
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
              aria-label={title}
              checked={agent.dm_enabled}
              aria-disabled={save.isPending || undefined}
              onCheckedChange={(next) => {
                if (!save.isPending) save.mutate(next);
              }}
            />
          ) : null
        }
      />
    </RowList>
  );
}
