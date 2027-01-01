import { useMutation, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { ConfirmDialog, RefusalNote, RowAction } from "@werft-ai/ui";
import { useState } from "react";
import { useI18n } from "../../../i18n/i18n.tsx";
import { slackKey } from "./queries.ts";
import { SECTION, slackFailure } from "./shared.ts";

/** Takes a channel deleted or archived in Slack off the agent's list. */
export function RemoveChannel({
  agentId,
  bindingId,
  name,
  onDone,
}: {
  readonly agentId: string;
  readonly bindingId: string;
  readonly name: string;
  readonly onDone: (text: string) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/agents/{id}/slack-bindings/{binding_id}", {
          params: { path: { id: agentId, binding_id: bindingId } },
        }),
      ),
    onSuccess: async () => {
      onDone(t("agentSlack.removed", { channel: name }));
      setAsking(false);
      await cache.invalidateQueries({
        queryKey: [...slackKey(client, agentId), "bindings"],
      });
      // The row and its button are gone.
      document.getElementById(SECTION.channels)?.focus();
    },
  });
  return (
    <>
      <RowAction
        aria-label={t("agentSlack.removeOf", { channel: name })}
        onClick={() => {
          remove.reset();
          setAsking(true);
        }}
      >
        {t("agentSlack.remove")}
      </RowAction>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("agentSlack.removeTitle", { channel: name })}
        consequence={t("agentSlack.removeConsequence")}
        confirmLabel={t("agentSlack.remove")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
      >
        {remove.error ? (
          <RefusalNote>{slackFailure(remove.error, t)}</RefusalNote>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
