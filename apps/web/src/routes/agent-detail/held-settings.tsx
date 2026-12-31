import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentCard,
  AgentDetail,
  SaveAgentResponse,
  SettingsSave,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Alert, AlertActions, Button } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { toApiCard } from "../../components/agent-card-form.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import {
  AgentSettingsConflict,
  revisionsOf,
  settingsChanged,
} from "../../components/agent-settings-conflict.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { TakesFocus } from "./placement.tsx";
import { draftVersion, shownVersion } from "./versions.tsx";

/** Why a save was kept but not applied, in words; a code this page lacks shows as sent. */
export function saveFailureText(t: Translate, reason: string | null): string {
  switch (reason) {
    case "model_not_in_connection":
      return t("agent.save.reason.model_not_in_connection");
    case "judgment_model_not_in_connection":
      return t("agent.save.reason.judgment_model_not_in_connection");
    case "credential_unbound":
      return t("agent.save.reason.credential_unbound");
    case "settings_refused":
      return t("agent.save.reason.settings_refused");
    case "connection_unknown":
      return t("agent.save.reason.connection_unknown");
    case "runtime_unsupported":
    case "tools_unknown":
      return t("agent.save.reason.runtime_unsupported");
    case "retries_exhausted":
      return t("agent.save.reason.retries_exhausted");
    case "revision_conflict":
      return t("agent.save.reason.revision_conflict");
    case "settings_unreadable":
      return t("agent.save.reason.settings_unreadable");
    default:
      return reason ?? t("agent.save.reason.other");
  }
}

const SAVED: Partial<Record<SettingsSave["status"], MessageKey>> = {
  applied: "agent.save.applied",
  saved: "agent.save.savedOnly",
  unchanged: "agent.savedNoChange",
  superseded: "agent.save.superseded",
};

/**
 * What a save of the card did. A status this page does not know is told as
 * not used: saying the settings are in use would claim what the server did
 * not answer.
 */
export function savedOutcome(
  t: Translate,
  save: SettingsSave,
  card?: AgentCard,
): Outcome {
  const saved = SAVED[save.status];
  // The card keeps the names it declared, and nothing reads them now.
  const unused = card?.capabilities.env?.length
    ? ` ${t("agent.save.envUnused")}`
    : "";
  return saved
    ? { kind: "notice", text: t(saved) + unused }
    : {
        kind: "error",
        text: t("agent.save.failed", {
          reason: saveFailureText(t, save.reason),
        }),
      };
}

/**
 * The save that is not in use, refused or only kept, with the ways on: save
 * it again, or put back what runs. Nothing while the agent runs what was
 * saved last, nor for an unpublished agent's save, which its publishing uses.
 */
export function HeldSettings({
  detail,
  manages,
}: {
  readonly detail: AgentDetail;
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [outcome, setOutcome] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const waiting = detail.draft;
  const running = detail.active_settings;
  const held = waiting !== null && (waiting.failure !== null || running);
  const result = useRef<HTMLOutputElement>(null);
  // A save that clears the line removes the button that had the keyboard; it
  // goes to the result instead of the page, unless it went elsewhere meanwhile.
  const cleared = useRef(false);
  useEffect(() => {
    if (waiting || !cleared.current) return;
    cleared.current = false;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) result.current?.focus();
  }, [waiting]);

  const resave = useMutation<SaveAgentResponse, ApiError, "retry" | "discard">({
    mutationFn: (mode) => {
      const [source, connection] =
        mode === "retry"
          ? [draftVersion(detail), waiting?.connection_id]
          : [shownVersion(detail), running?.connection_id];
      if (!source || !connection) throw new Error("nothing to save again");
      return unwrap(
        client.PATCH("/v1/agents/{id}", {
          params: { path: { id: detail.agent.id } },
          body: {
            card: toApiCard(source.card),
            connection_id: connection,
            // An unpublished agent is published only by its own button.
            activate: Boolean(running),
            expected_revisions: revisionsOf(detail),
          },
        }),
      ) as Promise<SaveAgentResponse>;
    },
    onMutate: () => {
      setOutcome(null);
      setConflict(false);
    },
    onSuccess: async ({ settings_save: save, ...updated }) => {
      cleared.current = updated.draft === null;
      setOutcome(
        save.status === "applied" || save.status === "unchanged"
          ? t("agent.draft.done")
          : savedOutcome(t, save).text,
      );
      queryClient.setQueryData(
        queryKeysOf(client).agent(detail.agent.id),
        updated,
      );
      await queryClient.invalidateQueries(agentListsFilter(client));
    },
    onError: (error) =>
      settingsChanged(error)
        ? setConflict(true)
        : setOutcome(agentRefusal(t, error, role)),
  });

  if (conflict)
    return (
      <TakesFocus on>
        <AgentSettingsConflict
          agentId={detail.agent.id}
          onReloaded={() => setConflict(false)}
        />
      </TakesFocus>
    );
  if (!held)
    return outcome ? (
      <output ref={result} tabIndex={-1} className="text-control">
        {outcome}
      </output>
    ) : null;
  return (
    <Alert variant={waiting.failure ? "red" : "amber"} data-status="held">
      <div className="flex min-w-0 flex-col gap-1">
        <output>
          {waiting.failure
            ? t("agent.save.failed", {
                reason: saveFailureText(t, waiting.failure),
              })
            : t("agent.draft.saved")}
          {running ? ` ${t("agent.draft.previous")}` : null}
        </output>
        {outcome ? <output>{outcome}</output> : null}
      </div>
      {manages ? (
        <AlertActions>
          <Button
            type="button"
            variant="outline"
            disabled={resave.isPending}
            once={true}
            onClick={() => resave.mutate("retry")}
          >
            {t("agent.draft.retry")}
          </Button>
          {running ? (
            <Button
              type="button"
              variant="ghost"
              disabled={resave.isPending}
              once={true}
              onClick={() => resave.mutate("discard")}
            >
              {t("agent.draft.discard")}
            </Button>
          ) : null}
        </AlertActions>
      ) : null}
    </Alert>
  );
}
