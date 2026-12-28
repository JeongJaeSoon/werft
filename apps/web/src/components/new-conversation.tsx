import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ApiError } from "@werft-ai/client";
import { unwrap } from "@werft-ai/client";
import type {
  AgentListItem,
  CreateSessionResponse,
  NewSessionShareScope,
} from "@werft-ai/contracts";
import { agentSessionListsFilter, sessionListsFilter } from "@werft-ai/core";
import { useAttachments, useWerft } from "@werft-ai/react";
import {
  AgentFace,
  AttachTextarea,
  filesUnavailable,
  useAttaching,
} from "@werft-ai/react/components";
import {
  AppNavItem,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  RadioGroup,
  RadioGroupItem,
  Text,
  useEnterSends,
} from "@werft-ai/ui";
import { SquarePen } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
  useId,
  useRef,
  useState,
} from "react";
import { queryKeysOf } from "../api/queries.ts";
import { useMe, useScopeReason } from "../auth/guard.tsx";
import { MESSAGE_MAX_BYTES } from "../auth/limits.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { newSessionRefusal } from "../routes/agent-detail/new-session.tsx";
import {
  EmergencyStopWord,
  listedAgentState,
  published,
  RosterStateDot,
} from "./agent-state.tsx";
import { FormError } from "./auth-page.tsx";
import { reasonCode } from "./refusal.ts";

const emergencyStopped = (agent: AgentListItem) =>
  listedAgentState(agent) === "emergencyStopped";

const utf8 = new TextEncoder();

/** Past this many agents the list gets a box to find one by name. */
const FIND_PAST = 8;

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

/** The line that says who will see it, for the scope actually sent. */
export function shareLineKey(
  scope: NewSessionShareScope,
  audienceLimited: boolean,
) {
  if (scope === "private") return "agent.newSession.share.privateHint";
  return audienceLimited
    ? "agent.newSession.share.teamHint"
    : "agent.newSession.share.workspaceHint";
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
export function startable(agent: AgentListItem): boolean {
  return (
    agent.activation === "active" &&
    !emergencyStopped(agent) &&
    !agent.awaiting_budget &&
    published(agent)
  );
}

/**
 * Starts a session: pick an agent, write the first message, and the session
 * it makes opens. `agents` are the work side's, in its order, or the one
 * agent whose screen it stands on.
 */
export function NewConversation({
  agents,
  title,
  trigger,
  onStarted,
}: {
  readonly agents: readonly AgentListItem[];
  /** The dialog's title and its button's words, for a start elsewhere. */
  readonly title?: string;
  /** The button that opens it, in place of the sidebar's row. */
  readonly trigger?: ReactElement;
  readonly onStarted?: () => void;
}) {
  const { t, locale } = useI18n();
  const name = title ?? t("shell.newChat");
  const { client, messages } = useWerft();
  const attaching = useAttaching(useAttachments());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const scopeReason = useScopeReason("sessions:write");
  const shareScope = startShareScope(useMe()?.session_defaults?.share_scope);
  const legendId = useId();
  const textId = useId();
  const hintId = useId();
  const itemId = useId();
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [missing, setMissing] = useState<"text" | "agent" | null>(null);
  // An answer that never came may still have made the session: the same key
  // and body get that session back.
  const unanswered = useRef<Attempt | null>(null);
  const tooLong = utf8.encode(message).length > MESSAGE_MAX_BYTES;
  const needle = find.trim().toLocaleLowerCase(locale);
  const listed = needle
    ? agents.filter((agent) =>
        agent.name.toLocaleLowerCase(locale).includes(needle),
      )
    : agents;
  // The pick follows the list: a filtered-out or stopped agent is never sent.
  const agent =
    listed.find((each) => each.id === picked && startable(each)) ??
    listed.find(startable);
  const create = useMutation<CreateSessionResponse, ApiError, Attempt>({
    mutationFn: ({ key, body }) =>
      unwrap(
        client.POST("/v1/sessions", {
          params: { header: { "Idempotency-Key": key } },
          body,
        }),
      ) as Promise<CreateSessionResponse>,
    onSuccess: async (created) => {
      // The dialog stays in the sidebar: what it held is sent, so it starts
      // empty next time.
      setFind("");
      setPicked(null);
      setMessage("");
      setMissing(null);
      unanswered.current = null;
      void queryClient.invalidateQueries(sessionListsFilter(client));
      void queryClient.invalidateQueries(agentSessionListsFilter(client));
      setOpen(false);
      onStarted?.();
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

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (create.isPending) return;
    if (message.trim() === "" && attaching.now.files.length === 0) {
      setMissing("text");
      document.getElementById(textId)?.focus();
      return;
    }
    // `agent` is startable, so it has active settings to start on.
    if (agent === undefined) {
      setMissing("agent");
      return;
    }
    if (tooLong) return;
    if (attaching.wait !== undefined) return attaching.say();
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
        if (next) {
          setMissing(null);
          create.reset();
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        {trigger ?? (
          <AppNavItem
            variant="filled"
            icon={<SquarePen aria-hidden="true" />}
            disabled={scopeReason !== undefined}
            title={scopeReason ?? name}
          >
            {name}
          </AppNavItem>
        )}
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-var(--werft-space-8))] overflow-y-auto sm:max-w-130 md:p-6"
        onOpenAutoFocus={(event) => {
          // With the agent already known, writing starts at once; with a
          // choice, the first field is the search or the list.
          if (agents.length !== 1) return;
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
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription>{t("shell.start.lead")}</DialogDescription>
          </DialogHeader>
          {/* A fieldset is as wide as its longest line unless told otherwise. */}
          <FieldSet className="min-w-0">
            <FieldLegend id={legendId} variant="label">
              {t("shell.start.agent")}
            </FieldLegend>
            {agents.length > FIND_PAST ? (
              <Input
                type="search"
                value={find}
                placeholder={t("shell.start.find")}
                aria-label={t("shell.start.find")}
                autoComplete="off"
                onChange={(event) => setFind(event.target.value)}
              />
            ) : null}
            {listed.length === 0 ? (
              <Text variant="sub">
                {t(
                  agents.length === 0
                    ? "shell.start.none"
                    : "shell.start.noMatch",
                )}
              </Text>
            ) : (
              <RadioGroup
                value={agent?.id ?? ""}
                onValueChange={(value) => {
                  setPicked(value);
                  setMissing(null);
                }}
                disabled={create.isPending}
                aria-labelledby={legendId}
                // One column no wider than the box: a long description would
                // push the state dot out of it.
                className="max-h-51 grid-cols-1 gap-0 overflow-y-auto rounded-control border"
              >
                {listed.map((each) => (
                  <Field
                    key={each.id}
                    orientation="horizontal"
                    data-agent={each.id}
                    className="min-h-10 items-center px-3 hover:bg-hover has-data-[state=checked]:bg-picked"
                  >
                    <RadioGroupItem
                      id={`${itemId}-${each.id}`}
                      value={each.id}
                      disabled={!startable(each)}
                    />
                    <FieldLabel
                      htmlFor={`${itemId}-${each.id}`}
                      className="flex min-w-0 flex-1 items-center gap-2 font-normal"
                    >
                      <AgentFace agent={each} />
                      <span className="truncate font-medium">{each.name}</span>
                      <Text
                        as="span"
                        variant="meta"
                        truncate
                        className="min-w-0 flex-1"
                      >
                        {emergencyStopped(each) ? (
                          <EmergencyStopWord short={false} />
                        ) : each.awaiting_budget ? (
                          t("budgetZero.state")
                        ) : (
                          (each.description ?? "")
                        )}
                      </Text>
                      <RosterStateDot agent={each} said={!startable(each)} />
                    </FieldLabel>
                  </Field>
                ))}
              </RadioGroup>
            )}
          </FieldSet>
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
              aria-invalid={missing === "text" || tooLong ? true : undefined}
              onKeyDown={onTextKey}
              onChange={(event) => {
                setMessage(event.target.value);
                setMissing(null);
              }}
            />
            <FieldDescription id={hintId}>
              {enterSends ? `${t("shell.start.hint")} ` : null}
              {t("shell.start.titleNote")}
            </FieldDescription>
            <FieldError>
              {missing === "text"
                ? t("shell.start.needText")
                : tooLong
                  ? t("agent.newSession.messageTooLong", {
                      max: MESSAGE_MAX_BYTES / 1024,
                    })
                  : null}
            </FieldError>
          </Field>
          <Text variant="sub" data-share-scope={shareScope}>
            {t(shareLineKey(shareScope, agent?.audience_limited === true))}
          </Text>
          {missing === "agent" ? (
            <FormError>{t("shell.start.needAgent")}</FormError>
          ) : null}
          {error ? <FormError>{error}</FormError> : null}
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
            <Button type="submit" disabled={create.isPending}>
              {create.isPending
                ? t("shell.start.sending")
                : t("shell.start.send")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
