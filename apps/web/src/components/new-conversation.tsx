import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ApiError } from "@werft-ai/client";
import { unwrap } from "@werft-ai/client";
import type {
  CreateSessionResponse,
  NewSessionShareScope,
} from "@werft-ai/contracts";
import { agentSessionListsFilter, sessionListsFilter } from "@werft-ai/core";
import { useAttachments, useWerft } from "@werft-ai/react";
import {
  AttachTextarea,
  filesUnavailable,
  useAttaching,
} from "@werft-ai/react/components";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DisabledReason,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  RefusalNote,
  Text,
  useEnterSends,
} from "@werft-ai/ui";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
  useId,
  useRef,
  useState,
} from "react";
import { queryKeysOf } from "../api/queries.ts";
import { useMe } from "../auth/guard.tsx";
import { MESSAGE_MAX_BYTES } from "../auth/limits.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { newSessionRefusal } from "../routes/agent-detail/new-session.tsx";
import { listedAgentState, published, type UsedAgent } from "./agent-state.tsx";
import { reasonCode } from "./refusal.ts";
import { audienceLine } from "./session-audience.ts";

const utf8 = new TextEncoder();

/**
 * Who sees the session about to open. The dialog has no choice of its own:
 * it sends the person's remembered choice, and the workspace when none is
 * remembered or the value is one this build does not know.
 */
export function startShareScope(
  saved: string | undefined,
): NewSessionShareScope {
  return saved === "private" || saved === "workspace" ? saved : "workspace";
}

type CreateBody = {
  readonly agent_id: string;
  readonly message: string;
  readonly share_scope: NewSessionShareScope;
  readonly remember_share_scope: false;
  readonly file_ids?: string[];
};

type Attempt = { readonly key: string; readonly body: CreateBody };

/** An agent a session can be asked of here: switched on, not stopped, with a budget. */
export function startable(agent: UsedAgent): boolean {
  return (
    agent.activation === "active" &&
    listedAgentState(agent) !== "emergencyStopped" &&
    !agent.awaiting_budget &&
    published(agent)
  );
}

/** Starts a session with the agent: write the first message, and the session it makes opens. */
export function NewConversation({
  agent,
  title,
  trigger,
}: {
  readonly agent: UsedAgent;
  readonly title: string;
  /** The button that opens it. */
  readonly trigger: ReactElement;
}) {
  const { t, locale } = useI18n();
  const { client, messages } = useWerft();
  const attaching = useAttaching(useAttachments());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const shareScope = startShareScope(useMe()?.session_defaults?.share_scope);
  const textId = useId();
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const sendButton = useRef<HTMLButtonElement>(null);
  // An answer that never came may still have made the session: the same key
  // and body get that session back.
  const unanswered = useRef<Attempt | null>(null);
  const lengthError =
    utf8.encode(message).length > MESSAGE_MAX_BYTES
      ? t("agent.newSession.messageTooLong", { max: MESSAGE_MAX_BYTES / 1024 })
      : undefined;
  const create = useMutation<CreateSessionResponse, ApiError, Attempt>({
    mutationFn: ({ key, body }) =>
      unwrap(
        client.POST("/v1/sessions", {
          params: { header: { "Idempotency-Key": key } },
          body,
        }),
      ) as Promise<CreateSessionResponse>,
    onSuccess: async (created) => {
      // What it held is sent, so it starts empty next time.
      setMessage("");
      unanswered.current = null;
      void queryClient.invalidateQueries(sessionListsFilter(client));
      void queryClient.invalidateQueries(agentSessionListsFilter(client));
      setOpen(false);
      await navigate({
        to: "/sessions/$id",
        params: { id: created.session_id },
      });
    },
    onError: (error) => {
      if (error.status >= 400 && error.status < 500) unanswered.current = null;
      if (reasonCode(error) === "agent_budget_zero")
        void queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).agents,
        });
    },
  });

  const withheld = create.isPending
    ? undefined
    : message.trim() === "" && attaching.now.files.length === 0
      ? t("shell.start.needText")
      : (lengthError ?? attaching.wait);
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (create.isPending) return;
    if (withheld !== undefined) {
      if (withheld === attaching.wait) attaching.say();
      // Enter in the text: the button says why once it has the keyboard.
      else if (message.trim() !== "") sendButton.current?.focus();
      return;
    }
    void attaching
      .send((ids) => {
        const body: CreateBody = {
          agent_id: agent.id,
          message,
          share_scope: shareScope,
          // Nothing was chosen here, so the remembered choice stays as it was.
          remember_share_scope: false,
          ...(ids.length > 0 ? { file_ids: ids } : {}),
        };
        const sent = unanswered.current;
        const next =
          sent !== null &&
          sent.body.agent_id === body.agent_id &&
          sent.body.message === body.message &&
          sent.body.share_scope === body.share_scope &&
          sent.body.file_ids?.join() === body.file_ids?.join()
            ? sent
            : { key: crypto.randomUUID(), body };
        unanswered.current = next;
        return create.mutateAsync(next);
      })
      // The dialog says why through `create.error`.
      .catch(() => {});
  };

  // Enter sends and Shift+Enter breaks the line, as the console's composer.
  const enterSends = useEnterSends();
  const onTextKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      !enterSends ||
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    submit();
  };

  const error = create.error
    ? filesUnavailable(create.error)
      ? messages["attach.lost"]
      : newSessionRefusal(create.error, t, locale)
    : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (create.isPending) return;
        // Closed by mistake, the message and the key of an unanswered send
        // are still there; only the last notices go.
        if (next) create.reset();
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-var(--werft-space-8))] overflow-y-auto sm:max-w-130 md:p-6"
        onOpenAutoFocus={(event) => {
          // Writing starts at once.
          event.preventDefault();
          document.getElementById(textId)?.focus();
        }}
      >
        <form
          onSubmit={submit}
          className="grid min-w-0 grid-cols-1 gap-4"
          noValidate
        >
          <DialogHeader className="text-left">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{t("shell.start.leadChosen")}</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor={textId}>{t("shell.start.first")}</FieldLabel>
            <AttachTextarea
              attaching={attaching}
              id={textId}
              rows={3}
              className="min-h-21"
              value={message}
              readOnly={create.isPending}
              aria-describedby={hintId}
              aria-invalid={lengthError ? true : undefined}
              onKeyDown={onTextKey}
              onChange={(event) => setMessage(event.target.value)}
            />
            <FieldDescription id={hintId}>
              {enterSends ? `${t("shell.start.hint")} ` : null}
              {t("shell.start.titleNote")}
            </FieldDescription>
            <FieldError>{lengthError}</FieldError>
          </Field>
          <Text variant="sub" data-share-scope={shareScope}>
            {audienceLine(t, locale, shareScope, agent)}
          </Text>
          <RefusalNote>{error}</RefusalNote>
          <DialogFooter className="flex-row justify-end">
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                disabled={create.isPending}
              >
                {t("agent.newSession.cancel")}
              </Button>
            </DialogClose>
            <DisabledReason mode="control" reason={withheld}>
              <Button
                ref={sendButton}
                type="submit"
                busy={create.isPending && t("shell.start.sending")}
              >
                {t("shell.start.send")}
              </Button>
            </DisabledReason>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
