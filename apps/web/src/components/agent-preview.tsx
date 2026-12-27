import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  ActivateAgentResponse,
  AgentDetail,
  CreateSessionResponse,
  PostSessionMessageResponse,
  SavedSettings,
} from "@werft-ai/contracts";
import {
  agentSessionListsFilter,
  sessionQuery,
  sessionsQuery,
  sessionTurnsQuery,
  waitingSessionsQuery,
} from "@werft-ai/core";
import { useSessionEvents, useSessionTurns, useWerft } from "@werft-ai/react";
import { SessionChat, StreamRestMark } from "@werft-ai/react/blocks";
import { TalkState } from "@werft-ai/react/components";
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  formatSettingLabel,
  LINK_TOUCH_CLASS,
  Text,
  Textarea,
} from "@werft-ai/ui";
import {
  type FormEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { queryKeysOf, teamQuery } from "../api/queries.ts";
import { useMe, useRole } from "../auth/guard.tsx";
import { MESSAGE_MAX_BYTES } from "../auth/limits.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { objectParticle } from "../i18n/korean-particle.ts";
import { agentRefusal } from "./agent-refusal.ts";
import { published } from "./agent-state.tsx";
import { FormError } from "./auth-page.tsx";
import { LoadFailure } from "./load-failure.tsx";
import {
  type ChannelPick,
  pickOf,
  SlackChannelPicker,
} from "./slack-channel-picker.tsx";
import { useSetTeamManagingChannel } from "./team-channel.ts";

const utf8 = new TextEncoder();

const newest = (history: readonly SavedSettings[]) =>
  [...history].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

/** The newest settings of this version on this connection. */
export function savedSettingsOf(
  detail: AgentDetail,
  versionId: string | null,
  connectionId: string,
): SavedSettings | undefined {
  return newest(
    detail.settings_history.filter(
      (settings) =>
        settings.version_id === versionId &&
        settings.connection_id === connectionId,
    ),
  );
}

/**
 * The settings a preview tries on this agent: the ones its draft saved, else,
 * with no draft and none published, the newest. None when nothing waits to
 * be tried, or when the draft's settings were never made: older ones would
 * stand in for the settings last saved.
 */
export function previewSettings(
  detail: AgentDetail,
): SavedSettings | undefined {
  const { draft } = detail;
  if (draft) {
    // A refused save left settings only for what was saved before it.
    if (draft.failure !== null) return undefined;
    const drafted = savedSettingsOf(
      detail,
      draft.version_id,
      draft.connection_id,
    );
    return drafted?.id === detail.agent.active_settings_id
      ? undefined
      : drafted;
  }
  return published(detail.agent) ? undefined : newest(detail.settings_history);
}

type StartBody = {
  settings_id: string;
  message: string;
  preview: true;
};
type Attempt = { readonly key: string; readonly body: StartBody };
type FollowUp = {
  readonly key: string;
  readonly sessionId: string;
  readonly message: string;
};

/**
 * Tries saved settings in a preview session: the first message starts one,
 * the next ones go to it. New settings need a new chat, so the caller keys
 * this on their id.
 */
export function PreviewChat({
  settingsId,
  agentName,
}: {
  readonly settingsId: string;
  readonly agentName: string;
}) {
  const { t } = useI18n();
  const me = useMe()?.user?.id;
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const fieldId = useId();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [blank, setBlank] = useState(false);
  const tooLong = utf8.encode(message).length > MESSAGE_MAX_BYTES;
  // An answer that never came may still have started the session; the same
  // key and body get that session back instead of a second one.
  const unanswered = useRef<Attempt | null>(null);
  const start = useMutation<CreateSessionResponse, ApiError, Attempt>({
    mutationFn: ({ key, body }) =>
      unwrap(
        client.POST("/v1/sessions", {
          params: { header: { "Idempotency-Key": key } },
          body,
        }),
      ) as Promise<CreateSessionResponse>,
    onSuccess: (created) => {
      unanswered.current = null;
      setSessionId(created.session_id);
      setMessage("");
      void queryClient.invalidateQueries({
        ...sessionsQuery(client),
        exact: true,
      });
      void queryClient.invalidateQueries({
        ...waitingSessionsQuery(client),
        exact: true,
      });
      void queryClient.invalidateQueries(agentSessionListsFilter(client));
    },
    onError: (error) => {
      if (error.status >= 400 && error.status < 500) unanswered.current = null;
    },
  });
  // The same holds for a later message: resent, it keeps its key.
  const unsent = useRef<FollowUp | null>(null);
  const send = useMutation<PostSessionMessageResponse, ApiError, FollowUp>({
    mutationFn: ({ key, sessionId: id, message: text }) =>
      unwrap(
        client.POST("/v1/sessions/{id}/messages", {
          params: { path: { id }, header: { "Idempotency-Key": key } },
          body: { message: text, mode: "enqueue" },
        }),
      ) as Promise<PostSessionMessageResponse>,
    onSuccess: (_, { sessionId: id }) => {
      unsent.current = null;
      setMessage("");
      void queryClient.invalidateQueries({
        ...sessionQuery(client, id),
        exact: true,
      });
      void queryClient.invalidateQueries(sessionTurnsQuery(client, id));
    },
    onError: (error) => {
      if (error.status >= 400 && error.status < 500) unsent.current = null;
    },
  });
  const open = sessionId !== null;
  const events = useSessionEvents(sessionId ?? "", open);
  const turns = useSessionTurns(sessionId ?? "", open);
  const session = useQuery({
    ...sessionQuery(client, sessionId ?? ""),
    enabled: open,
  });
  const status = session.data?.status;
  const pending = start.isPending || send.isPending;
  // The send button turns off while sending, and focus falls to <body> or the
  // dialog itself; give it back to the field unless the person moved on.
  const field = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const refocus = () => {
    const page = field.current?.ownerDocument;
    const active = page?.activeElement ?? page?.body;
    if (
      active &&
      (active === page?.body ||
        active.getAttribute("role") === "dialog" ||
        (active !== field.current && form.current?.contains(active)))
    )
      field.current?.focus();
  };
  const failure = start.error ?? send.error;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (message.trim() === "") {
      setBlank(true);
      return;
    }
    if (tooLong) return;
    if (sessionId !== null) {
      const again = unsent.current;
      const followUp =
        again?.sessionId === sessionId && again.message === message
          ? again
          : { key: crypto.randomUUID(), sessionId, message };
      unsent.current = followUp;
      send.mutate(followUp, { onSettled: refocus });
      return;
    }
    const resend = unanswered.current;
    const next =
      resend?.body.message === message
        ? resend
        : {
            key: crypto.randomUUID(),
            body: {
              settings_id: settingsId,
              message,
              preview: true as const,
            },
          };
    unanswered.current = next;
    start.mutate(next, { onSettled: refocus });
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {sessionId === null ? (
        <Text variant="sub">{t("agents.preview.empty")}</Text>
      ) : (
        <>
          <StreamRestMark rest={events.rest} onWake={events.wake} />
          <SessionChat
            events={events.events}
            state={events.state}
            failedAttempts={events.failedAttempts}
            onReconnect={events.reconnect}
            rest={events.rest}
            onWake={events.wake}
            turns={turns.data?.items}
            agentName={agentName}
            viewerUserId={me}
            after={
              status === "running" ||
              status === "queued" ||
              status === "needs_input" ? (
                <TalkState agent={{ name: agentName }} state={status}>
                  <output>
                    {t(
                      status === "needs_input"
                        ? "agents.preview.needsInput"
                        : (`sessions.status.${status}` as const),
                    )}
                  </output>
                </TalkState>
              ) : null
            }
          />
          <Link
            to="/sessions/$id"
            params={{ id: sessionId }}
            className={`${LINK_TOUCH_CLASS} self-start text-link underline-offset-2 hover:underline`}
          >
            {t("agents.preview.openSession")}
          </Link>
        </>
      )}
      <form
        ref={form}
        onSubmit={submit}
        noValidate
        className="flex min-w-0 flex-col gap-3"
      >
        <Field>
          <FieldLabel htmlFor={fieldId}>
            {t("agents.preview.message")}
          </FieldLabel>
          <Textarea
            ref={field}
            id={fieldId}
            rows={3}
            value={message}
            readOnly={pending}
            aria-invalid={blank || tooLong ? true : undefined}
            onChange={(event) => {
              setMessage(event.target.value);
              setBlank(false);
            }}
          />
          <FieldError>
            {blank
              ? t("agent.newSession.messageRequired")
              : tooLong
                ? t("agent.newSession.messageTooLong", {
                    max: MESSAGE_MAX_BYTES / 1024,
                  })
                : null}
          </FieldError>
        </Field>
        {failure ? (
          <FormError>{agentRefusal(t, failure, role)}</FormError>
        ) : null}
        <div>
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? t("agents.preview.sending") : t("agents.preview.send")}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** A preview chat over the page, for settings tried from the agent's page. */
export function PreviewDialog({
  settings,
  agentName,
  onClose,
  returnTo,
}: {
  /** Open while set. */
  readonly settings: SavedSettings | null;
  readonly agentName: string;
  readonly onClose: () => void;
  /** Where focus goes on close when the button that opened it is gone. */
  readonly returnTo?: RefObject<HTMLElement | null>;
}) {
  const { t, locale } = useI18n();
  const open = settings !== null;
  // The screens open it from their own buttons, with no Dialog.Trigger for
  // Radix to give focus back to. A layout effect runs before Radix's focus
  // move, so what holds focus then is the opener.
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement as HTMLElement | null;
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[40rem]"
        onCloseAutoFocus={(event) => {
          // An opener gone with its form, or one that lost focus while it
          // was disabled (focus then sat on <body>), gives way to the
          // caller's fallback.
          const own = opener.current;
          const back =
            own?.isConnected && own !== own.ownerDocument.body
              ? own
              : returnTo?.current;
          if (!back?.isConnected) return;
          event.preventDefault();
          back.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t("agents.preview.dialogTitle", {
              settings: formatSettingLabel(settings?.label ?? "", locale),
            })}
          </DialogTitle>
          <DialogDescription>
            {t("agents.preview.dialogDescription")}
          </DialogDescription>
        </DialogHeader>
        {settings ? (
          <PreviewChat
            key={settings.id}
            settingsId={settings.id}
            agentName={agentName}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Publishes settings: activates them with the revision the screen read. The
 * agent lists are read again whatever the answer, since a lost answer may
 * still have published it.
 */
export function usePublishAgent(agentId: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<
    ActivateAgentResponse,
    ApiError,
    { readonly settingsId: string; readonly expected: number }
  >({
    mutationFn: ({ settingsId, expected }) =>
      unwrap(
        client.POST("/v1/agents/{id}/activate", {
          params: { path: { id: agentId } },
          body: { settings_id: settingsId, expected_revision: expected },
        }),
      ),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeysOf(client).agents }),
  });
}

/**
 * The confirmation before publishing, naming the team that gains the agent.
 * Only an agent with no active settings is published here. When its team has
 * no managing channel yet, it asks for one first: the announcement of the
 * agent goes there.
 */
export function PublishDialog({
  open,
  onOpenChange,
  agent,
  team,
  teamId,
  busy,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly agent: string;
  readonly team: string;
  readonly teamId: string;
  readonly busy: boolean;
  readonly onConfirm: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const id = useId();
  const read = useQuery({ ...teamQuery(client, teamId), enabled: open });
  const set = useSetTeamManagingChannel(teamId);
  const [pick, setPick] = useState<ChannelPick>(pickOf(""));
  const [failure, setFailure] = useState<string | null>(null);
  // Only a null asks: a server older than the field sends none, and could
  // not take the channel either.
  const asks = read.data?.managing_slack_channel_id === null;
  const reading = read.isPending || read.isError;
  const channel = pick.channelId;
  const confirm = () => {
    if (!asks) {
      onConfirm();
      return;
    }
    if (channel === null) return;
    setFailure(null);
    set.mutate(channel, {
      onSuccess: onConfirm,
      onError: (error) => setFailure(agentRefusal(t, error, role)),
    });
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agents.publish.title")}
      consequence={t("agents.publish.consequence", { team })}
      confirmLabel={
        busy || set.isPending
          ? t("agents.publish.publishing")
          : t("agents.publish.confirm")
      }
      cancelLabel={t("common.cancel")}
      busy={busy || set.isPending}
      confirmDisabled={reading || (asks && channel === null)}
      confirmDescribedBy={asks ? `${id}-hint` : undefined}
      onConfirm={confirm}
    >
      {read.isError ? (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      ) : null}
      {asks ? (
        <Field>
          <FieldLabel>{t("agents.publish.channelLabel")}</FieldLabel>
          <Text id={`${id}-hint`} variant="meta">
            {t("agents.publish.channelHint", { team })}
          </Text>
          <SlackChannelPicker
            teamId={teamId}
            pick={pick}
            label={t("agents.publish.channelLabel")}
            onChange={(next) => {
              setFailure(null);
              setPick(next);
            }}
          />
        </Field>
      ) : null}
      {/* The app is made after publishing, so whether it is in the channel is
          not yet known: say what a private channel needs. */}
      {read.data?.managing_slack_channel_id === undefined ? null : (
        <Text variant="meta">
          {t("agents.publish.inviteHint", {
            // Korean marks the name as the object with a particle it decides.
            agent: locale === "ko" ? `${agent}${objectParticle(agent)}` : agent,
          })}
        </Text>
      )}
      {failure === null ? null : <FormError>{failure}</FormError>}
    </ConfirmDialog>
  );
}
