import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  Agent,
  AgentDetail,
  ConnectionOption,
  CreateSessionResponse,
  NewSessionShareScope,
  SavedSettings,
} from "@werft-ai/contracts";
import {
  agentSessionListsFilter,
  sessionsQuery,
  waitingSessionsQuery,
} from "@werft-ai/core";
import { useAttachments, useWerft } from "@werft-ai/react";
import {
  AttachTextarea,
  filesUnavailable,
  guidanceFor,
  useAttaching,
} from "@werft-ai/react/components";
import {
  Button,
  buttonVariants,
  cn,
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
  FieldLegend,
  FieldSet,
  focusBack,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
  RowMenu,
  RowMenuItem,
  Text,
} from "@werft-ai/ui";
import { SquarePen } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { connectionsQuery, queryKeys } from "../../api/queries.ts";
import { isRestricted, useMe, useScopeReason } from "../../auth/guard.tsx";
import { MESSAGE_MAX_BYTES } from "../../auth/limits.ts";
import { ReasonButton } from "../../auth/reason-button.tsx";
import { published } from "../../components/agent-state.tsx";
import {
  budgetZeroRefusal,
  useBudgetZeroReason,
} from "../../components/budget-zero.tsx";
import { runsModel } from "../../components/connection-options.tsx";
import { reasonCode } from "../../components/refusal.ts";
import {
  audienceLine,
  type SessionAudience,
} from "../../components/session-audience.ts";
import { settingsLine } from "../../components/settings-id.tsx";
import { errorKey, type Translate, useI18n } from "../../i18n/i18n.tsx";

const utf8 = new TextEncoder();

type AgentBlock = "archived" | "paused" | "emergencyStopped" | "noSettings";
type SettingsBlock = "connection";

function consolePolicyBlock(
  agent: Pick<Agent, "status" | "active_settings_id" | "emergency_stop">,
): AgentBlock | null {
  if (agent.status === "paused" && agent.emergency_stop)
    return "emergencyStopped";
  if (agent.status !== "active") return agent.status;
  return published(agent) ? null : "noSettings";
}

// Only the connection is foreseen here. Whether a session starts without a
// repository, or on its settings' one, depends on the agent's GitHub settings
// row, which this screen does not read, so the server's refusal says so.
function foreseenServerRefusal(
  settings: Pick<SavedSettings, "connection_id" | "runtime_config_snapshot">,
  connections: readonly ConnectionOption[] | undefined,
): SettingsBlock | null {
  if (connections === undefined) return null;
  const connection = connections.find(
    (listed) => listed.id === settings.connection_id,
  );
  const model = settings.runtime_config_snapshot.model;
  return connection === undefined ||
    (typeof model === "string" && !runsModel(connection, model))
    ? "connection"
    : null;
}

/**
 * The active settings this build cannot read: the detail still names them, but
 * carries none or lists them among the unreadable rows.
 */
export function unreadableActiveSettings(detail: AgentDetail): string | null {
  const id = detail.agent.active_settings_id;
  if (id === null) return null;
  // `?? false`: an API from before the field omits it mid-rollout.
  const listed =
    detail.unreadable_settings?.some((row) => row.id === id) ?? false;
  return detail.active_settings === null || listed ? id : null;
}

export interface NewSessionStart {
  /** The agent a start would name; null while it has no settings to run. */
  readonly agentId: string | null;
  readonly reason: ReactNode | undefined;
  /** The same reason where a button may sit in it: a settings id is copyable. */
  readonly line: ReactNode | undefined;
  /** The change history is where the reason is fixed. */
  readonly fixedInHistory: boolean;
}

export function useNewSessionStart(detail: AgentDetail): NewSessionStart {
  const { t } = useI18n();
  const { client } = useWerft();
  const scopeReason = useScopeReason("sessions:write");
  const settings = detail.active_settings;
  const connections = useQuery({
    ...connectionsQuery(client),
    enabled: settings !== null,
  });
  const stopped = consolePolicyBlock(detail.agent);
  const budgetZero = useBudgetZeroReason(detail.agent);
  const unreadable = unreadableActiveSettings(detail);
  const agentId =
    unreadable === null && settings !== null ? detail.agent.id : null;
  const blocked = (reason: string | undefined) => ({
    agentId,
    reason,
    line: reason,
    fixedInHistory: false,
  });
  // One reason at a time, in this order: the next shows once it is lifted.
  if (scopeReason !== undefined) return blocked(scopeReason);
  if (stopped !== null) return blocked(t(AGENT_REASONS[stopped]));
  // Who sets a budget is the page's banner's to say.
  if (detail.agent.awaiting_budget)
    return {
      ...blocked(budgetZero ?? t("budgetZero.state")),
      line: t("budgetZero.newSession"),
    };
  if (unreadable !== null) {
    const say = (copy: boolean) =>
      settingsLine(
        (vars) => t("newSession.settingsUnreadable", vars),
        unreadable,
        { copy },
      );
    return {
      agentId,
      reason: say(false),
      line: say(true),
      fixedInHistory: true,
    };
  }
  const refused = settings
    ? foreseenServerRefusal(settings, connections.data?.items)
    : null;
  return blocked(refused === null ? undefined : t(SETTINGS_REASONS[refused]));
}

const AGENT_REASONS = {
  archived: "agent.newSession.blocked.archived",
  paused: "agent.newSession.blocked.paused",
  emergencyStopped: "agent.estop.newSessionBlocked",
  noSettings: "agent.newSession.blocked.noSettings",
} as const satisfies Record<AgentBlock, Parameters<Translate>[0]>;

const SETTINGS_REASONS = {
  connection: "agent.newSession.blocked.connection",
} as const satisfies Record<SettingsBlock, Parameters<Translate>[0]>;

/** The agent page's button, with why it is withheld written under it. */
export function NewSessionAction({
  start,
  audience,
  toHistory,
}: {
  readonly start: NewSessionStart;
  readonly audience: SessionAudience;
  /** The way to where unreadable settings are fixed. */
  readonly toHistory: ReactNode;
}) {
  return (
    <div
      data-slot="new-session"
      // Pressed often, so what stands beside it is set apart. The room is on
      // this side: a button that wraps under it then starts where it does.
      className="flex min-w-0 flex-col items-start gap-1.5 md:not-last:mr-2 lg:max-w-80 lg:items-end lg:text-end"
    >
      <NewSessionButton start={start} audience={audience} />
      {start.line === undefined ? null : (
        <Text variant="sub" className="wrap-anywhere">
          {start.line}
          {start.fixedInHistory ? <> {toHistory}</> : null}
        </Text>
      )}
    </div>
  );
}

type CreateBody = {
  agent_id: string;
  message: string;
  share_scope: NewSessionShareScope;
  file_ids?: string[];
};

// The order the choice reads in; the record keeps a new value from going
// unlabelled.
const SHARE_SCOPES = {
  private: "agent.newSession.share.private",
  workspace: "agent.newSession.share.workspace",
} as const satisfies Record<NewSessionShareScope, Parameters<Translate>[0]>;

/**
 * Who sees the session about to open, and that the next one starts the same.
 */
function ShareScopeChoice({
  value,
  onChange,
  disabled,
  audience,
}: {
  readonly value: NewSessionShareScope;
  readonly onChange: (next: NewSessionShareScope) => void;
  readonly disabled: boolean;
  readonly audience: SessionAudience;
}) {
  const { t, locale } = useI18n();
  const legendId = useId();
  const hintId = useId();
  const itemId = useId();
  return (
    <FieldSet>
      <FieldLegend id={legendId} variant="label">
        {t("agent.newSession.share")}
      </FieldLegend>
      <RadioGroup
        value={value}
        onValueChange={(next) => onChange(next as NewSessionShareScope)}
        disabled={disabled}
        aria-labelledby={legendId}
        aria-describedby={hintId}
        className="flex flex-wrap gap-x-6 gap-y-2"
      >
        {(Object.keys(SHARE_SCOPES) as NewSessionShareScope[]).map((scope) => (
          <Field key={scope} orientation="horizontal" className="w-auto">
            <RadioGroupItem id={`${itemId}-${scope}`} value={scope} />
            <FieldLabel htmlFor={`${itemId}-${scope}`}>
              {t(SHARE_SCOPES[scope])}
            </FieldLabel>
          </Field>
        ))}
      </RadioGroup>
      <FieldDescription id={hintId}>
        {audienceLine(t, locale, value, audience)}{" "}
        {t("agent.newSession.share.kept")}
      </FieldDescription>
    </FieldSet>
  );
}
type Attempt = {
  readonly key: string;
  readonly body: CreateBody;
};

const refusedByServer = (error: ApiError) =>
  error.status >= 400 && error.status < 500;

// The create request's refusals about `extensions`, by `details.reason_code`.
const SKILL_REFUSALS = new Set([
  "required_removed",
  "required_replaced",
  "forbidden_revived",
  "bundle_not_approved",
  "no_current_version",
  "skill_name_collision",
  "feature_unsupported",
  "skill_tool_not_allowed",
]);

function skillRefusalOf(
  error: ApiError,
): { reason: string; bundle: string } | null {
  if (error.code !== "UNSUPPORTED_CAPABILITY") return null;
  const details = error.details as { bundle?: unknown } | null;
  const reason = reasonCode(error);
  if (typeof reason !== "string" || !SKILL_REFUSALS.has(reason)) return null;
  return {
    reason,
    bundle: typeof details?.bundle === "string" ? details.bundle : "",
  };
}

/** The settings id a start was refused for as one this build cannot read. */
function unreadableSettingsOf(error: ApiError): string | null {
  if (error.code !== "AGENT_SETTINGS_UNAVAILABLE") return null;
  const details = error.details as { settings_id?: unknown } | null;
  return reasonCode(error) === "settings_unreadable" &&
    typeof details?.settings_id === "string"
    ? details.settings_id
    : null;
}

/** What a person reads when the server refuses to start a session. */
export function newSessionRefusal(
  error: ApiError,
  t: Translate,
  locale: Parameters<typeof guidanceFor>[1],
): ReactNode {
  if (isRestricted(error)) return t("guard.restricted");
  const skill = skillRefusalOf(error);
  if (skill !== null)
    return skill.reason === "feature_unsupported"
      ? skill.bundle === ""
        ? t("newSession.skillsUnsupported")
        : t("newSession.skillRequiredUnsupported", { name: skill.bundle })
      : skill.reason === "skill_tool_not_allowed"
        ? t("newSession.skillToolMissing", { name: skill.bundle })
        : t("newSession.skillRefused", { name: skill.bundle });
  const unreadable = unreadableSettingsOf(error);
  if (unreadable !== null)
    return settingsLine(
      (vars) => t("newSession.settingsUnreadable", vars),
      unreadable,
    );
  if (reasonCode(error) === "agent_budget_zero") return budgetZeroRefusal(t);
  const key = errorKey(error.code);
  return key === "error.UNKNOWN"
    ? (guidanceFor(error.code, locale) ?? t(key))
    : t(key);
}

export function NewSessionButton({
  start,
  audience,
  inBand = false,
  inMenu = false,
}: {
  readonly start: NewSessionStart;
  /** The agent the session is opened with. */
  readonly audience: SessionAudience;
  /** Drawn as the way on in a stopped session's band. */
  readonly inBand?: boolean;
  /** The first item of the ⋯ on a phone's line, where a button has no room. */
  readonly inMenu?: boolean;
}) {
  const { agentId, reason, line } = start;
  const { t, locale } = useI18n();
  const { client, messages } = useWerft();
  const attaching = useAttaching(useAttachments());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [message, setMessage] = useState("");
  // The person's last choice here, until they pick in this dialog; a server
  // before `session_defaults`, or one sending a value this build does not
  // know, reads as the workspace default.
  const saved: string | undefined = useMe()?.session_defaults?.share_scope;
  const remembered: NewSessionShareScope =
    saved !== undefined && Object.hasOwn(SHARE_SCOPES, saved)
      ? (saved as NewSessionShareScope)
      : "workspace";
  const [picked, setPicked] = useState<NewSessionShareScope | null>(null);
  const shareScope = picked ?? remembered;
  const blank = message.trim() === "" && attaching.now.files.length === 0;
  // The server's limit is UTF-8 bytes, so a character count would not match.
  const tooLong = utf8.encode(message).length > MESSAGE_MAX_BYTES;
  // An answer that never came may still have made the session. Sending the
  // same key and the same body gets that session back, also once the agent
  // has no settings to start on.
  const unanswered = useRef<Attempt | null>(null);
  const create = useMutation<CreateSessionResponse, ApiError, Attempt>({
    mutationFn: ({ key, body }) =>
      unwrap(
        client.POST("/v1/sessions", {
          params: { header: { "Idempotency-Key": key } },
          body,
        }),
      ) as Promise<CreateSessionResponse>,
    onSuccess: async (created) => {
      unanswered.current = null;
      // The choice sent is the person's default now.
      void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      void queryClient.invalidateQueries({
        ...sessionsQuery(client),
        exact: true,
      });
      void queryClient.invalidateQueries({
        ...waitingSessionsQuery(client),
        exact: true,
      });
      void queryClient.invalidateQueries(agentSessionListsFilter(client));
      await navigate({
        to: "/sessions/$id",
        params: { id: created.session_id },
      });
    },
    onError: (error) => {
      if (refusedByServer(error)) unanswered.current = null;
    },
  });
  const refusal = (error: ApiError) =>
    filesUnavailable(error)
      ? messages["attach.lost"]
      : newSessionRefusal(error, t, locale);
  // A changed choice is another request, under a key of its own.
  const sameAsUnanswered = (files = attaching.ids) => {
    const sent = unanswered.current;
    return sent?.body.message === message &&
      (sent.body.file_ids ?? []).join() === files.join() &&
      sent.body.share_scope === shareScope
      ? sent
      : null;
  };
  // The detail may be read again while the dialog is open and carry no settings
  // for a new request: say why. An unanswered one still sends as it was.
  const nothingToSend = agentId === null && sameAsUnanswered() === null;
  const lengthError = tooLong
    ? t("agent.newSession.messageTooLong", { max: MESSAGE_MAX_BYTES / 1024 })
    : undefined;
  const withheld = create.isPending
    ? undefined
    : nothingToSend
      ? line
      : blank
        ? t("agent.newSession.messageRequired")
        : (lengthError ?? attaching.wait);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    if (withheld !== undefined) {
      if (withheld === attaching.wait) attaching.say();
      return;
    }
    void attaching
      .send((ids) => {
        const next = sameAsUnanswered(ids) ?? {
          key: crypto.randomUUID(),
          body: {
            // `withheld` holds a new request without one back.
            agent_id: agentId as string,
            message,
            share_scope: shareScope,
            ...(ids.length > 0 ? { file_ids: ids } : {}),
          },
        };
        unanswered.current = next;
        return create.mutateAsync(next);
      })
      // The dialog says why through `create.error`.
      .catch(() => {});
  };
  const change = (next: boolean) => {
    if (create.isPending) return;
    setOpen(next);
    // Opened again, it starts from the person's choice as now saved.
    if (next) setPicked(null);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      {inMenu ? (
        <RowMenu label={t("agentSkills.actions")}>
          {(close) => (
            <RowMenuItem
              reason={reason}
              onSelect={() => {
                setOpener(close());
                change(true);
              }}
            >
              {t("agent.newSession")}
            </RowMenuItem>
          )}
        </RowMenu>
      ) : (
        <DialogTrigger asChild>
          <ReasonButton
            className={
              inBand
                ? cn(
                    buttonVariants({ variant: "outline", size: "sm" }),
                    "border-border-strong",
                  )
                : buttonVariants({ variant: "outline" })
            }
            reason={reason}
          >
            <SquarePen aria-hidden="true" />
            {t(inBand ? "dm.newSession" : "agent.newSession")}
          </ReasonButton>
        </DialogTrigger>
      )}
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        {...(inMenu ? { onCloseAutoFocus: focusBack(opener) } : {})}
      >
        <form onSubmit={submit} className="grid min-w-0 gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("agent.newSession.title")}</DialogTitle>
            <DialogDescription>
              {t("agent.newSession.description")}
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor={fieldId}>
              {t("agent.newSession.message")}
            </FieldLabel>
            <AttachTextarea
              attaching={attaching}
              id={fieldId}
              rows={5}
              value={message}
              readOnly={create.isPending}
              aria-invalid={tooLong ? true : undefined}
              onChange={(event) => setMessage(event.target.value)}
            />
            <FieldError>{lengthError}</FieldError>
          </Field>
          <ShareScopeChoice
            value={shareScope}
            onChange={setPicked}
            disabled={create.isPending}
            audience={audience}
          />
          <RefusalNote>{create.error && refusal(create.error)}</RefusalNote>
          <DialogFooter>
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
                type="submit"
                disabled={create.isPending}
                busy={create.isPending && t("agent.newSession.submitting")}
              >
                {t("agent.newSession.submit")}
              </Button>
            </DisabledReason>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
