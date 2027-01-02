import { useQueryClient } from "@tanstack/react-query";
import { isApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Card,
  RefusalNote,
  StatusText,
  Text,
  Textarea,
  VisibleText,
} from "@werft-ai/ui";
import { useState } from "react";
import { useSentPress } from "../components/sent-press.ts";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import type { Outcome } from "./dm-state.ts";
import { talkChanged } from "./dm-talk-data.ts";

/**
 * What the agent took a message to ask, for its person to start as it is or
 * as they change it. What is on screen is what is sent, letter for letter.
 */
export function TaskDraft({
  agentId,
  outcome: { turnId, draft },
  team = false,
  mine = true,
}: {
  readonly agentId: string;
  readonly outcome: Extract<Outcome, { kind: "draft" }>;
  /** It stands in the agent's talk with its team. */
  readonly team?: boolean;
  /** The reader asked for it; anyone else reads it and starts nothing. */
  readonly mine?: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  /** The person's own version; null while the draft stands as it is. */
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  const sent = useSentPress();
  const start = async () => {
    const refused = sent();
    setBusy(true);
    setFailed(null);
    try {
      await unwrap(
        client.POST(
          team
            ? "/v1/agents/{id}/team-talk/task-drafts/{turn_id}/start"
            : "/v1/agents/{id}/dm/task-drafts/{turn_id}/start",
          {
            params: { path: { id: agentId, turn_id: turnId } },
            body: { draft: draft.text, text: edited ?? draft.text },
          },
        ),
      );
    } catch (error) {
      const why = isApiError(error, "REVISION_CONFLICT")
        ? "dm.draft.changed"
        : isApiError(error)
          ? errorKey(error.code)
          : "error.UNKNOWN";
      if (refused(t(why))) setFailed(why);
    }
    await talkChanged(queryClient, client, agentId);
    setBusy(false);
  };
  const open = draft.state === "open";
  return (
    <Card
      variant="framed"
      data-slot="dm-task-draft"
      data-outcome="draft"
      className="w-full max-w-170 gap-2 p-4"
    >
      <Text>{t(open ? "dm.draft.title" : "dm.draft.accepted")}</Text>
      {open && edited !== null ? (
        <Textarea
          aria-label={t("dm.draft.text")}
          autoFocus
          dir="auto"
          // All of it is what is started, so none of it scrolls out of sight.
          className="max-h-none"
          value={edited}
          disabled={busy}
          onChange={(event) => setEdited(event.target.value)}
        />
      ) : (
        <Text
          as="p"
          dir="auto"
          className="whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          <VisibleText text={draft.text} />
        </Text>
      )}
      {draft.repository === null ? null : (
        <Text variant="meta" className="[overflow-wrap:anywhere]">
          {t("dm.draft.repository", { repository: draft.repository })}
        </Text>
      )}
      <RefusalNote>{failed ? t(failed) : null}</RefusalNote>
      {open && !mine ? null : open ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            once={true}
            disabled={busy || edited?.trim() === ""}
            onClick={() => void start()}
          >
            {t("dm.draft.start")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => setEdited(edited === null ? draft.text : null)}
          >
            {t(edited === null ? "dm.draft.edit" : "common.cancel")}
          </Button>
        </div>
      ) : (
        <output className="text-control">
          <StatusText status="run">{t("dm.draft.starting")}</StatusText>
        </output>
      )}
    </Card>
  );
}
