import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type { AgentListItem } from "@werft-ai/contracts";
import {
  draftKey,
  keepDraft,
  keptDraft,
  useAttachments,
  useWerft,
} from "@werft-ai/react";
import { requestKeys } from "@werft-ai/react/blocks";
import {
  Composer,
  filesUnavailable,
  useAttaching,
} from "@werft-ai/react/components";
import { Button, Link, Text } from "@werft-ai/ui";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { linkedAccountsQuery, queryKeysOf } from "../api/queries.ts";
import { KEY_SERVICE_UNUSABLE } from "../api/retry.ts";
import { DM_TEXT_MAX } from "../auth/limits.ts";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { retryWaitMs, type SendFailure, sendFailure } from "./dm-state.ts";
import { talkChanged } from "./dm-talk-data.ts";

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
  readonly state: SendState;
  /**
   * The key a send that may have been kept went out under: the same text and
   * files are sent again under it, so the server answers that message, not a
   * second.
   */
  readonly kept: {
    readonly body: string;
    readonly files: string;
    readonly id: string;
  } | null;
  /** After a 429 nothing goes out until this time (epoch ms). */
  readonly waitUntil: number | null;
}

const EMPTY: Draft = {
  text: "",
  state: { kind: "idle" },
  kept: null,
  waitUntil: null,
};

// One draft per caller, agent and place, kept in memory so leaving a thread
// and coming back finds it as it was; its text outlives the page's reload.
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();

function draftAt(key: string): Draft {
  const known = drafts.get(key);
  if (known) return known;
  const text = keptDraft(key);
  if (text === "") return EMPTY;
  const draft = { ...EMPTY, text };
  drafts.set(key, draft);
  return draft;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function updateDraft(key: string, update: (draft: Draft) => Draft) {
  const next = update(draftAt(key));
  keepDraft(key, next.text);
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

/** A thread of the caller's own talk, that talk itself, or the agent's team's. */
type Place = { readonly topicId: string } | "talk" | "team";

const placeOf = (agentId: string, place: Place): string =>
  `dm:${agentId}:${typeof place === "string" ? place : place.topicId}`;

const PLACEHOLDER = {
  talk: "dm.composer.placeholder",
  mine: "dm.talk.composer.mine",
  team: "dm.talk.composer.team",
  thread: "dm.talk.composer.thread",
} as const satisfies Record<string, MessageKey>;

/** Puts one of `examples` in the talk's box, where nothing of the caller's own stands. */
export function fillTalk(
  client: ApiClient,
  agentId: string,
  example: string,
  examples: readonly string[],
) {
  updateDraft(draftKey(client, placeOf(agentId, "talk")), (current) =>
    current.text.trim() === "" || examples.includes(current.text)
      ? { ...current, text: example }
      : current,
  );
}

/**
 * Writes to the agent in the caller's own DM: into the thread `topicId`, or
 * the talk itself when it is null; or, as `team`, in the talk of its team.
 * While the agent takes no one-to-one conversations (`off`)
 * a notice stands in its place; text written before it turned off stays
 * shown in the closed field. While its rollout is not on (`notOn`) the field
 * is closed under a line that says what sending would do, not the line a
 * sent message gets, so a topic showing both never says it twice. While the
 * agent has no budget (`budgetZero`) or an emergency stop holds it
 * (`stopped`) the field is closed too, and the page's banner says why.
 */
export function DmComposer({
  agent,
  topicId,
  team = false,
  beside = false,
  over = null,
  joined = false,
  off,
  notOn,
  budgetZero,
  stopped,
}: {
  readonly agent: Pick<AgentListItem, "id" | "name">;
  readonly topicId: string | null;
  readonly team?: boolean;
  /** The team's talk is a tab away: the box says whose this one is. */
  readonly beside?: boolean;
  /** Stands over the box; with `joined` the two are one card. */
  readonly over?: ReactNode;
  readonly joined?: boolean;
  readonly off: boolean;
  readonly notOn: boolean;
  readonly budgetZero: boolean;
  readonly stopped: boolean;
}) {
  const { t, locale } = useI18n();
  const agentId = agent.id;
  const { client, messages } = useWerft();
  const place = placeOf(
    agentId,
    team ? "team" : topicId === null ? "talk" : { topicId },
  );
  const attachments = useAttachments(place);
  const attaching = useAttaching(attachments);
  const queryClient = useQueryClient();
  const key = draftKey(client, place);
  const draft = useSyncExternalStore(subscribe, () => draftAt(key));
  const { text, state } = draft;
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
  useEffect(() => {
    updateDraft(key, (current) =>
      current.state.kind === "failed" &&
      ((current.state.failure === "dmOff" && !off) ||
        (current.state.failure === "budgetZero" && !budgetZero))
        ? { ...current, state: { kind: "idle" } }
        : current,
    );
  }, [key, off, budgetZero]);

  const send = async (body: string, fileIds: readonly string[]) => {
    const { kept } = draftAt(key);
    const files = fileIds.join();
    const id =
      kept?.body === body && kept.files === files
        ? kept.id
        : crypto.randomUUID();
    updateDraft(key, (current) => ({
      ...current,
      kept: { body, files, id },
      state: { kind: "sending" },
    }));
    try {
      const params = { path: { id: agentId } };
      const said = {
        client_message_id: id,
        body,
        ...(fileIds.length > 0 ? { file_ids: [...fileIds] } : {}),
      };
      if (team)
        await unwrap(
          client.POST("/v1/agents/{id}/team-talk/messages", {
            params,
            body: said,
          }),
        );
      else
        await unwrap(
          client.POST("/v1/agents/{id}/dm/messages", {
            params,
            body: { ...said, topic_id: topicId },
          }),
        );
      attachments.sent(fileIds);
      updateDraft(key, (current) => ({
        // What was typed on while it was sent stays.
        text: current.text.trim() === body ? "" : current.text,
        state: { kind: "sent" },
        kept: null,
        waitUntil: null,
      }));
      void talkChanged(queryClient, client, agentId);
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
        void talkChanged(queryClient, client, agentId);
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
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {over}
        <DmOffNotice />
      </div>
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys only move between the controls in it
    <div
      className="flex min-w-0 flex-col gap-2"
      data-slot="chat-foot"
      onKeyDown={requestKeys}
    >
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
      ) : team ? null : (
        <SlackUnlinked />
      )}
      <div className="flex min-w-0 flex-col">
        {over}
        <Composer
          disabled={shut || waiting}
          withheld={
            text.trim().length > DM_TEXT_MAX
              ? t("dm.composer.tooLong", {
                  max: DM_TEXT_MAX.toLocaleString(locale),
                })
              : undefined
          }
          joined={joined}
          placeholder={t(
            PLACEHOLDER[
              team
                ? "team"
                : topicId !== null
                  ? "thread"
                  : beside
                    ? "mine"
                    : "talk"
            ],
            { name: agent.name },
          )}
          messages={{
            label: t("dm.composer.label"),
            send: t("dm.composer.send"),
            keys: t("dm.composer.hint"),
            queued: t("dm.composer.label"),
          }}
          value={text}
          onValueChange={(next) =>
            updateDraft(key, (current) => ({
              ...current,
              text: typeof next === "function" ? next(current.text) : next,
              state:
                current.state.kind === "sent"
                  ? { kind: "idle" }
                  : current.state,
            }))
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
      </div>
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
      <output data-send={state.kind} className="empty:absolute">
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
