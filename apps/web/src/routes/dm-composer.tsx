import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { PostDmMessageResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Composer } from "@werft-ai/react/components";
import { Button, Link, Text } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { linkedAccountsQuery, queryKeysOf, scopedKey } from "../api/queries.ts";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { retryWaitMs, type SendFailure, sendFailure } from "./dm-state.ts";

type SendState =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "sent" }
  | {
      readonly kind: "failed";
      readonly failure: SendFailure;
      readonly error: unknown;
      readonly body: string;
    };

/**
 * Writes to the agent in the caller's own DM: into `topicId`, or a new topic
 * when it is null. While the agent takes no one-to-one conversations (`off`)
 * a notice stands in its place; text written before it turned off stays
 * shown in the closed field.
 */
export function DmComposer({
  agentId,
  topicId,
  off,
}: {
  readonly agentId: string;
  readonly topicId: string | null;
  readonly off: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [state, setState] = useState<SendState>({ kind: "idle" });
  // The key a send that may have been kept went out under: the same text is
  // sent again under it, so the server answers that message, not a second.
  const kept = useRef<{ readonly body: string; readonly id: string } | null>(
    null,
  );
  // After a 429 nothing goes out until its Retry-After has passed.
  const [wait, setWait] = useState<number | null>(null);
  useEffect(() => {
    if (wait === null) return;
    const id = setTimeout(() => setWait(null), wait);
    return () => clearTimeout(id);
  }, [wait]);
  // A refused send's dm_off line goes once the reads show it on again.
  const [wasOff, setWasOff] = useState(off);
  if (wasOff !== off) {
    setWasOff(off);
    if (!off && state.kind === "failed" && state.failure === "dmOff") {
      setState({ kind: "idle" });
    }
  }

  const send = async (body: string) => {
    const id =
      kept.current?.body === body ? kept.current.id : crypto.randomUUID();
    kept.current = { body, id };
    setState({ kind: "sending" });
    try {
      const sent = (await unwrap(
        client.POST("/v1/agents/{id}/dm/messages", {
          params: { path: { id: agentId } },
          body: { topic_id: topicId, client_message_id: id, body },
        }),
      )) as PostDmMessageResponse;
      kept.current = null;
      setState({ kind: "sent" });
      setText((current) => (current.trim() === body ? "" : current));
      void queryClient.invalidateQueries({
        queryKey: scopedKey(client, "dm-topics", agentId),
      });
      void queryClient.invalidateQueries({
        queryKey: scopedKey(client, "dm-topic", agentId, sent.topic_id),
      });
      if (topicId === null) {
        void navigate({
          to: "/dm/$agentId",
          params: { agentId },
          search: { topic: sent.topic_id },
          replace: true,
        });
      }
    } catch (error) {
      const failure = sendFailure(error);
      if (failure !== "retry") kept.current = null;
      if (isApiError(error) && error.status === 429) {
        setWait(retryWaitMs(error));
      }
      setState({ kind: "failed", failure, error, body });
      if (failure === "dmOff") {
        // The agent's setting changed: the reads show it is off.
        void queryClient.invalidateQueries({
          queryKey: scopedKey(client, "dm-topics", agentId),
        });
        void queryClient.invalidateQueries({
          queryKey: scopedKey(client, "dm-topic", agentId),
        });
        void queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).agents,
        });
      }
      throw error;
    }
  };

  const failed = state.kind === "failed" ? state : null;
  if (off && text === "") return <DmOffNotice />;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-slot="dm-composer">
      {off ? <DmOffNotice /> : <SlackUnlinked />}
      <Composer
        disabled={off || wait !== null}
        messages={{
          label: t("dm.composer.label"),
          send: t("dm.composer.send"),
          hint: t("dm.composer.hint"),
          queued: t("dm.composer.label"),
        }}
        value={text}
        onValueChange={(next) => {
          setText(next);
          if (state.kind === "sent") setState({ kind: "idle" });
        }}
        onSend={send}
        pending={state.kind === "sending"}
        error={
          wait !== null
            ? t("dm.composer.wait")
            : failed
              ? t(failureKey(failed.failure, failed.error))
              : undefined
        }
      />
      {failed?.failure === "retry" && !off && wait === null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => void send(failed.body).catch(() => {})}
        >
          {t("dm.composer.resend")}
        </Button>
      ) : null}
      <output data-send={state.kind}>
        {state.kind === "sending" || state.kind === "sent" ? (
          <Text as="span" variant="meta">
            {t(
              state.kind === "sending"
                ? "dm.composer.sending"
                : "dm.composer.sent",
            )}
          </Text>
        ) : null}
      </output>
    </div>
  );
}

/** Where the field would be while the agent takes no one-to-one conversations. */
export function DmOffNotice() {
  const { t } = useI18n();
  return (
    <Text
      variant="sub"
      data-dm="off"
      className="rounded-card bg-secondary px-3 py-2"
    >
      {t("dm.composerOff")}
    </Text>
  );
}

function failureKey(failure: SendFailure, error: unknown): MessageKey {
  if (failure === "retry") return "dm.composer.failed";
  if (failure === "dmOff") return "dm.notStarted.dmOff";
  const code = (error as ApiError).code;
  if (code === "BAD_REQUEST") return "dm.composer.invalid";
  if (code === "IDEMPOTENCY_CONFLICT") return "dm.composer.conflict";
  return errorKey(code);
}

/**
 * Without a linked Slack account the conversation stays on the web. Not
 * shown when the accounts cannot be read.
 */
function SlackUnlinked() {
  const { t } = useI18n();
  const { client } = useWerft();
  const accounts = useQuery(linkedAccountsQuery(client));
  if (
    accounts.data === undefined ||
    accounts.data.items.some(
      (account) => account.provider === "slack" && account.status !== "revoked",
    )
  ) {
    return null;
  }
  return (
    <Text
      variant="meta"
      data-slot="dm-slack-unlinked"
      className="rounded-card bg-secondary px-3 py-2"
    >
      {t("dm.composer.slackUnlinked")}{" "}
      <Link asChild underline="always">
        <RouterLink to="/settings/linked-accounts">
          {t("dm.composer.slackLink")}
        </RouterLink>
      </Link>
    </Text>
  );
}
