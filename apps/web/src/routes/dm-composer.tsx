import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink, useRouter } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { PostDmMessageResponse } from "@werft-ai/contracts";
import { useAttachments, useWerft } from "@werft-ai/react";
import {
  Composer,
  filesUnavailable,
  useAttaching,
} from "@werft-ai/react/components";
import { Button, Link, Text } from "@werft-ai/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { linkedAccountsQuery, queryKeysOf, scopedKey } from "../api/queries.ts";
import { KEY_SERVICE_UNUSABLE } from "../api/retry.ts";
import { DM_TEXT_MAX } from "../auth/limits.ts";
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
      readonly fileIds: readonly string[];
    };

interface Draft {
  readonly text: string;
  /**
   * Where the text goes, set as its writing began (`topic: null` starts a
   * topic), so a topic opened elsewhere meanwhile does not take it.
   */
  readonly into: { readonly topic: string | null } | null;
  readonly state: SendState;
  /**
   * The key a send that may have been kept went out under: the same text and
   * files are sent again under it, so the server answers that message, not a
   * second.
   */
  readonly kept: {
    readonly body: string;
    readonly files: string;
    readonly topic: string | null;
    readonly id: string;
  } | null;
  /** After a 429 nothing goes out until this time (epoch ms). */
  readonly waitUntil: number | null;
}

const EMPTY: Draft = {
  text: "",
  into: null,
  state: { kind: "idle" },
  kept: null,
  waitUntil: null,
};

// One draft per caller, agent and place, kept in memory so leaving a topic
// and coming back finds it as it was.
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function updateDraft(key: string, update: (draft: Draft) => Draft) {
  const next = update(drafts.get(key) ?? EMPTY);
  if (
    next.text === "" &&
    next.state.kind === "idle" &&
    next.kept === null &&
    next.waitUntil === null
  ) {
    drafts.delete(key);
  } else {
    drafts.set(key, next);
  }
  for (const listener of listeners) listener();
}

/**
 * Writes to the agent in the caller's own DM: into `topicId`, or a new topic
 * when it is null. While the agent takes no one-to-one conversations (`off`)
 * a notice stands in its place; text written before it turned off stays
 * shown in the closed field. While its rollout is not on (`notOn`) the field
 * is closed under a line that says what sending would do, not the line a
 * sent message gets, so a topic showing both never says it twice. While the
 * agent has no budget (`budgetZero`) or an emergency stop holds it
 * (`stopped`) the field is closed too, and the page's banner says why.
 */
export function DmComposer({
  agentId,
  place,
  topicId,
  off,
  notOn,
  budgetZero,
  stopped,
}: {
  readonly agentId: string;
  /** Whose draft it is: the whole conversation's, a new topic's, or one topic's by id. */
  readonly place: "stream" | "new" | (string & {});
  readonly topicId: string | null;
  readonly off: boolean;
  readonly notOn: boolean;
  readonly budgetZero: boolean;
  readonly stopped: boolean;
}) {
  const { t, locale } = useI18n();
  const { client, messages } = useWerft();
  const attachments = useAttachments(`dm:${agentId}:${place}`);
  const attaching = useAttaching(attachments);
  const queryClient = useQueryClient();
  const router = useRouter();
  const key = JSON.stringify(scopedKey(client, "dm-draft", agentId, place));
  const draft = useSyncExternalStore(subscribe, () => drafts.get(key) ?? EMPTY);
  const { text, state } = draft;
  const setState = (next: SendState) =>
    updateDraft(key, (current) => ({ ...current, state: next }));
  const waiting = draft.waitUntil !== null && Date.now() < draft.waitUntil;
  useEffect(() => {
    if (draft.waitUntil === null) return;
    const id = setTimeout(
      () => updateDraft(key, (current) => ({ ...current, waitUntil: null })),
      Math.max(draft.waitUntil - Date.now(), 0),
    );
    return () => clearTimeout(id);
  }, [key, draft.waitUntil]);
  // "Sent" belongs to the visit that saw it; coming back starts idle.
  useEffect(
    () => () =>
      updateDraft(key, (current) =>
        current.state.kind === "sent"
          ? { ...current, state: { kind: "idle" } }
          : current,
      ),
    [key],
  );
  // A refused send's line goes once the reads show its cause is over.
  const [closed, setClosed] = useState({ off, budgetZero });
  if (closed.off !== off || closed.budgetZero !== budgetZero) {
    setClosed({ off, budgetZero });
    if (
      state.kind === "failed" &&
      ((state.failure === "dmOff" && !off) ||
        (state.failure === "budgetZero" && !budgetZero))
    ) {
      setState({ kind: "idle" });
    }
  }

  const send = async (body: string, fileIds: readonly string[]) => {
    const { kept, into } = drafts.get(key) ?? EMPTY;
    const topic = into === null ? topicId : into.topic;
    const files = fileIds.join();
    const id =
      kept?.body === body && kept.files === files && kept.topic === topic
        ? kept.id
        : crypto.randomUUID();
    updateDraft(key, (current) => ({
      ...current,
      kept: { body, files, topic, id },
      state: { kind: "sending" },
    }));
    try {
      const sent = (await unwrap(
        client.POST("/v1/agents/{id}/dm/messages", {
          params: { path: { id: agentId } },
          body: {
            topic_id: topic,
            client_message_id: id,
            body,
            ...(fileIds.length > 0 ? { file_ids: [...fileIds] } : {}),
          },
        }),
      )) as PostDmMessageResponse;
      attachments.sent(fileIds);
      updateDraft(key, (current) => {
        const more = current.text.trim() !== body;
        return {
          text: more ? current.text : "",
          // What was typed on while it was sent goes after it.
          into: more ? { topic: sent.topic_id } : null,
          state: { kind: "sent" },
          kept: null,
          waitUntil: null,
        };
      });
      void queryClient.invalidateQueries({
        queryKey: scopedKey(client, "dm-topics", agentId),
      });
      void queryClient.invalidateQueries({
        queryKey: scopedKey(client, "dm-topic", agentId, sent.topic_id),
      });
      const stream = queryClient.invalidateQueries({
        queryKey: scopedKey(client, "dm-messages", agentId),
      });
      if (place === "new") {
        // Read first, so the conversation shown next ends in the new topic
        // and the message after this one goes into it.
        await stream;
        // The caller may have gone elsewhere meanwhile.
        const here = router.state.matches.at(-1);
        if (
          here?.routeId === "/authed/dm/$agentId" &&
          here.params.agentId === agentId &&
          here.search.new === true
        ) {
          void router.navigate({
            to: "/dm/$agentId",
            params: { agentId },
            replace: true,
          });
        }
      }
    } catch (error) {
      if (filesUnavailable(error)) attachments.lost(fileIds);
      const failure = sendFailure(error);
      updateDraft(key, (current) => ({
        ...current,
        state: { kind: "failed", failure, error, body, fileIds },
        kept: failure === "retry" ? current.kept : null,
        waitUntil:
          isApiError(error) && error.status === 429
            ? Date.now() + retryWaitMs(error)
            : current.waitUntil,
      }));
      if (failure === "dmOff") {
        // The agent's setting changed: the reads show it is off.
        void queryClient.invalidateQueries({
          queryKey: scopedKey(client, "dm-messages", agentId),
        });
        void queryClient.invalidateQueries({
          queryKey: scopedKey(client, "dm-topic", agentId),
        });
      }
      if (failure === "dmOff" || failure === "budgetZero") {
        void queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).agents,
        });
      }
      throw error;
    }
  };

  const failed = state.kind === "failed" ? state : null;
  const shut = off || notOn || budgetZero || stopped;
  if (off && text === "" && attaching.now.files.length === 0)
    return <DmOffNotice />;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-slot="dm-composer">
      {off ? (
        <DmOffNotice />
      ) : notOn ? (
        <Text
          variant="sub"
          data-dm="not-on"
          className="rounded-card bg-secondary px-3 py-2"
        >
          {t("dm.composer.notOn")}
        </Text>
      ) : (
        <SlackUnlinked />
      )}
      {place === "new" && !shut ? (
        <Text
          variant="meta"
          data-slot="dm-new"
          className="flex flex-wrap items-center gap-x-3"
        >
          {t("dm.composer.newTopic")}
          <Link asChild underline="always">
            <RouterLink
              to="/dm/$agentId"
              params={{ agentId }}
              replace={true}
              activeOptions={{ includeSearch: true, exact: true }}
            >
              {t("dm.composer.newTopicCancel")}
            </RouterLink>
          </Link>
        </Text>
      ) : null}
      <Composer
        disabled={shut || waiting}
        withheld={
          text.trim().length > DM_TEXT_MAX
            ? t("dm.composer.tooLong", {
                max: DM_TEXT_MAX.toLocaleString(locale),
              })
            : undefined
        }
        placeholder={t("dm.composer.placeholder")}
        messages={{
          label: t("dm.composer.label"),
          send: t("dm.composer.send"),
          keys: t("dm.composer.hint"),
          queued: t("dm.composer.label"),
        }}
        value={text}
        onValueChange={(next) =>
          updateDraft(key, (current) => {
            const written =
              typeof next === "function" ? next(current.text) : next;
            return {
              ...current,
              text: written,
              into:
                written === "" ? null : (current.into ?? { topic: topicId }),
              state:
                current.state.kind === "sent"
                  ? { kind: "idle" }
                  : current.state,
            };
          })
        }
        onSend={send}
        attaching={attaching}
        pending={state.kind === "sending"}
        error={
          waiting
            ? t("dm.composer.wait")
            : failed
              ? filesUnavailable(failed.error)
                ? messages["attach.lost"]
                : t(failureKey(failed.failure, failed.error))
              : undefined
        }
      />
      {stopped && !off ? (
        <Text variant="meta" data-dm="stopped">
          {t("dm.composer.stopped")}
        </Text>
      ) : budgetZero && !off ? (
        <Text variant="meta" data-dm="budget-zero">
          {t("budgetZero.composer")}
        </Text>
      ) : null}
      {failed?.failure === "retry" && !shut && !waiting ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          once={true}
          onClick={() => void send(failed.body, failed.fileIds).catch(() => {})}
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
  if (isApiError(error, KEY_SERVICE_UNUSABLE))
    return errorKey(KEY_SERVICE_UNUSABLE);
  if (failure === "retry") return "dm.composer.failed";
  if (failure === "dmOff") return "dm.notStarted.dmOff";
  if (failure === "budgetZero") return "dm.ended.budgetZero";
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
        <RouterLink to="/account" hash="linked-accounts">
          {t("dm.composer.slackLink")}
        </RouterLink>
      </Link>
    </Text>
  );
}
