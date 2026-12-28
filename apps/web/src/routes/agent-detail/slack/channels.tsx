import { useMutation, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Code,
  CopyButton,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  formatTableDateTime,
  Input,
  Link,
  NativeSelect,
  NativeSelectOption,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RowAction,
  RowList,
  RowListItem,
  RowMenu,
  RowMenuItem,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
  Switch,
  Text,
} from "@werft-ai/ui";
import { Lock, Plus } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useMe } from "../../../auth/guard.tsx";
import {
  useAdministersAgent,
  useManagesAgent,
} from "../../../components/agent-access.tsx";
import { LoadFailure } from "../../../components/load-failure.tsx";
import type { Notify } from "../../../components/toast.tsx";
import {
  type MessageKey,
  type Translate,
  useI18n,
} from "../../../i18n/i18n.tsx";
import { reasonCodeOf } from "../../workspace-slack.tsx";
import type { SlackApp } from "./actions.ts";
import { Outcome, RecheckButton, RecheckError } from "./app.tsx";
import {
  ChannelSettingsWindow,
  type SharedUse,
  SharedUseLink,
  SharedUseRows,
  sharedChannelLine,
} from "./channel-settings.tsx";
import {
  EmergencyStopDialog,
  EmergencyStopLine,
  type EmergencyStopTarget,
} from "./emergency-stop.tsx";
import {
  slackKey,
  useSlackBindings,
  useSlackChannelNames,
  useSlackChannels,
  useSlackHome,
  useSlackNotice,
} from "./queries.ts";
import { RemoveChannel } from "./remove-channel.tsx";
import { type BindingEdit, bindChannel, saveBinding } from "./save-binding.ts";
import {
  type Binding,
  type BindingChange,
  eventSubscriptionsUrl,
  isLive,
  SECTION,
  SECTION_TARGET,
  slackFailure,
  slackReason,
} from "./shared.ts";

/**
 * The server joins a public channel once its response is on, so a private
 * channel waits for `/invite`, and a public one only after a person removed
 * the bot from it. The binding's membership wins; a channel not bound or
 * not checked yet falls back to the channel list.
 */
function awaitsInvite(
  binding: Binding | undefined,
  listed: { readonly private?: boolean; readonly member: boolean } | undefined,
): boolean {
  if (binding?.membership)
    return binding.membership.state === "awaiting_invite";
  const isPrivate = binding
    ? binding.surface_kind === "private_channel"
    : listed?.private;
  return Boolean(isPrivate && listed && !listed.member);
}

/** Slack's error code for joining an archived channel. */
const ARCHIVED_ERROR = "is_archived";

const JOIN_TROUBLE = {
  join_failed: {
    badge: "slack.joinFailed",
    variant: "red",
    why: "slack.joinFailedWhy",
    retry: "slack.joinFailedRetry",
  },
  config_error: {
    badge: "slack.configError",
    variant: "amber",
    why: "slack.configErrorWhy",
    retry: "slack.configErrorRetry",
  },
} as const;

/**
 * A live binding whose bot Slack kept out. A channel the bot left or Slack
 * deleted already says so with its status.
 */
function joinTroubleOf(
  binding: Binding | undefined,
): keyof typeof JOIN_TROUBLE | null {
  const state = binding?.membership?.state;
  if (binding?.status === "left" || binding?.status === "gone") return null;
  return state === "join_failed" || state === "config_error" ? state : null;
}

/** The trouble in a badge; why, with Slack's code, and how to retry, on a press. */
function JoinTrouble({
  kind,
  error,
  name,
}: {
  readonly kind: keyof typeof JOIN_TROUBLE;
  readonly error: string | null | undefined;
  readonly name: string;
}) {
  const { t } = useI18n();
  const copy = JOIN_TROUBLE[kind];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Badge asChild variant={copy.variant}>
          <button
            type="button"
            aria-label={t("slack.joinTroubleOf", {
              state: t(copy.badge),
              channel: name,
            })}
          >
            {t(copy.badge)}
          </button>
        </Badge>
      </PopoverTrigger>
      <PopoverContent>
        <p className="m-0 [overflow-wrap:anywhere]">
          {error
            ? `${t(copy.why)} ${t("slack.slackErrorCode", { code: error })}`
            : t(copy.why)}
        </p>
        <p className="m-0">{t(copy.retry)}</p>
      </PopoverContent>
    </Popover>
  );
}

/** Copies the `/invite` line for a channel the bot has not joined. */
function InviteCopy({
  command,
  notify,
}: {
  readonly command: string;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const [manual, setManual] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (manual) field.current?.focus();
  }, [manual]);
  return (
    <>
      <CopyButton
        value={command}
        variant="ghost"
        size="sm"
        className="h-5 min-w-5 px-1"
        aria-label={t("slack.copyInvite")}
        title={command}
        icon="copy"
        iconClassName="size-3.5 shrink-0"
        fallbackField={field}
        onResult={(ok) => {
          setManual(!ok);
          notify(t(ok ? "slack.copied" : "slack.copyFailed"));
        }}
      />
      {manual ? (
        <Input
          ref={field}
          readOnly
          value={command}
          size={command.length}
          aria-label={t("slack.inviteCommand")}
          className="h-6 w-auto px-2 font-mono text-caption"
          onFocus={(event) => event.currentTarget.select()}
        />
      ) : null}
    </>
  );
}

type ReportMode = NonNullable<Binding["report_mode"]>;
const REPORT_LABEL = {
  notify_only: "slack.report.notify_only",
  progress: "slack.report.progress",
  per_step: "slack.report.per_step",
} as const satisfies Record<ReportMode, MessageKey>;
const REPORT_MODES = Object.keys(REPORT_LABEL) as ReportMode[];
// The select's value for a channel that picks none (stored null).
const REPORT_DEFAULT = "default";
// A flex item and the select's wrapper both default to min-width:auto, so a
// long option label would push the dialog wider; let the wrapper shrink instead.
const SELECT_LINE =
  "mt-1 flex items-center gap-2 [&>[data-slot=native-select-wrapper]]:min-w-0 [&>[data-slot=native-select-wrapper]]:flex-1";

/**
 * A channel that picks none reports as its agent's default, which is the
 * server's `defaultReportMode` (a value import of contracts is not allowed
 * here): progress once the agent answers in conversations, per step before.
 */
function defaultReportOf(rollout: string | undefined): ReportMode | null {
  if (rollout === undefined) return null;
  return rollout === "on" ? "progress" : "per_step";
}

/** What an agent's admin answers to a private channel that waits. */
const DECISIONS = [
  {
    decision: "approve",
    variant: "default",
    label: "slack.approve",
    of: "slack.approveChannel",
  },
  {
    decision: "reject",
    variant: "outline",
    label: "agentSlack.reject",
    of: "agentSlack.rejectChannel",
  },
] as const;

type Listen = Binding["listen"];
const LISTEN_LABEL = {
  free: "agentSlack.listen.free",
  mention: "agentSlack.listen.mention",
  off: "agentSlack.listen.off",
} as const satisfies Record<Listen, MessageKey>;

const WEEK_MS = 7 * 86_400_000;
const CHANGED = {
  slack: {
    by: "slack.proactive.changedSlackBy",
    anon: "slack.proactive.changedSlack",
  },
  web: {
    by: "slack.proactive.changedWebBy",
    anon: "slack.proactive.changedWeb",
  },
} as const satisfies Record<"slack" | "web", Record<"by" | "anon", MessageKey>>;

/**
 * What a channel is listened to for: every message, or mentions only. A
 * channel shared with another organization has no such choice. Under a channel
 * moved to mentions, who moved it and when, since Slack's own button
 * moves it too.
 */
function ListenRow({
  row,
  name,
  busy,
  refusalId,
  onChange,
}: {
  readonly row: Binding;
  readonly name: string;
  readonly busy: boolean;
  /** The refusal of this row's last pick, when there is one. */
  readonly refusalId: string | undefined;
  readonly onChange: (listen: Listen) => void;
}) {
  const { t, locale } = useI18n();
  const changed = row.listen === "mention" ? row.listen_changed : null;
  return (
    <SettingRow
      title={t("agentSlack.listen.column")}
      meta={
        <>
          <span className={SELECT_LINE}>
            <NativeSelect
              aria-label={t("agentSlack.listen.of", { channel: name })}
              value={row.listen}
              aria-disabled={busy}
              aria-invalid={refusalId !== undefined}
              aria-describedby={refusalId}
              onChange={(event) => onChange(event.target.value as Listen)}
            >
              <NativeSelectOption value="free">
                {t(LISTEN_LABEL.free)}
              </NativeSelectOption>
              <NativeSelectOption value="mention">
                {t(LISTEN_LABEL.mention)}
              </NativeSelectOption>
              {/* The switch beside it turns a channel off; one saved so reads so. */}
              {row.listen === "off" ? (
                <NativeSelectOption value="off">
                  {t(LISTEN_LABEL.off)}
                </NativeSelectOption>
              ) : null}
            </NativeSelect>
            {refusalId ? (
              <Badge variant="red">{t("slack.listenRefused")}</Badge>
            ) : null}
          </span>
          {changed ? (
            <Text as="span" variant="sub">
              {t(
                CHANGED[changed.via][changed.by_name === null ? "anon" : "by"],
                { name: changed.by_name ?? "" },
              )}
              {" · "}
              {new Intl.DateTimeFormat(
                locale,
                Date.now() - Date.parse(changed.at) < WEEK_MS
                  ? { weekday: "long" }
                  : { month: "short", day: "numeric" },
              ).format(new Date(changed.at))}
            </Text>
          ) : null}
        </>
      }
    />
  );
}

/** How a channel's tasks report, and what the default stands for now. */
function ReportRow({
  row,
  name,
  defaultNow,
  busy,
  refusalId,
  onChange,
}: {
  readonly row: Binding;
  readonly name: string;
  /** Null until it is known how the agent answers. */
  readonly defaultNow: string | null;
  readonly busy: boolean;
  /** The refusal of this row's last pick, when there is one. */
  readonly refusalId: string | undefined;
  readonly onChange: (mode: ReportMode | null) => void;
}) {
  const { t } = useI18n();
  const nowId = useId();
  const now = row.report_mode ? null : defaultNow;
  return (
    <SettingRow
      title={t("slack.reportColumn")}
      meta={
        <>
          <span className={SELECT_LINE}>
            <NativeSelect
              aria-label={t("slack.reportOf", { channel: name })}
              value={row.report_mode ?? REPORT_DEFAULT}
              aria-disabled={busy}
              aria-invalid={refusalId !== undefined}
              aria-describedby={refusalId ?? (now ? nowId : undefined)}
              onChange={(event) =>
                onChange(
                  event.target.value === REPORT_DEFAULT
                    ? null
                    : (event.target.value as ReportMode),
                )
              }
            >
              <NativeSelectOption value={REPORT_DEFAULT}>
                {t("slack.report.default")}
              </NativeSelectOption>
              {REPORT_MODES.map((value) => (
                <NativeSelectOption key={value} value={value}>
                  {t(REPORT_LABEL[value])}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {refusalId ? (
              <Badge variant="red">{t("slack.listenRefused")}</Badge>
            ) : null}
          </span>
          {now ? (
            <Text as="span" id={nowId} variant="sub">
              {now}
            </Text>
          ) : null}
        </>
      }
    />
  );
}

function VisibilityBadge({ isPrivate }: { readonly isPrivate: boolean }) {
  const { t } = useI18n();
  return (
    <Badge variant={isPrivate ? "gray" : "green"}>
      {isPrivate ? (
        <Lock aria-hidden="true" className="size-3" strokeWidth={1.5} />
      ) : null}
      {t(isPrivate ? "slack.private" : "slack.public")}
    </Badge>
  );
}

// A Slack channel name has no break point, so a long one must be allowed to
// break anywhere or it runs under the tag in the right column.
function ChannelName({ children }: { readonly children: string }) {
  return (
    <span title={children} className="line-clamp-2 [overflow-wrap:anywhere]">
      {children}
    </span>
  );
}

/** Why the server would not turn the agent's account on, in the row's words. */
function agentAccountRefusal(error: unknown, t: Translate): string {
  switch (reasonCodeOf(error)) {
    case "agent_account_external_shared":
      return t("slack.agentAccount.external");
    case "sharing_unknown":
      return t("slack.agentAccount.sharingUnknown");
    case "guest_in_channel":
      return t("slack.agentAccount.guest");
    case "guest_unknown":
      return t("slack.agentAccount.guestUnknown");
    default:
      return slackFailure(error, t);
  }
}

/** When a guest paused the channel's agent account; null while it is not. */
function guestPausedAt(row: Binding): string | null {
  return row.agent_account === true
    ? (row.agent_account_guest_paused_at ?? null)
    : null;
}

/** The pause in one word; why, since when and what ends it, on a press. */
function GuestPause({
  at,
  name,
}: {
  readonly at: string;
  readonly name: string;
}) {
  const { t, locale } = useI18n();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Badge asChild variant="amber">
          <button
            type="button"
            aria-label={t("slack.agentAccount.pausedOf", { channel: name })}
          >
            {t("slack.agentAccount.pausedShort")}
          </button>
        </Badge>
      </PopoverTrigger>
      <PopoverContent>
        <p className="m-0">{t("slack.agentAccount.paused")}</p>
        <p className="m-0">
          {t("slack.agentAccount.pausedAt", {
            at: formatTableDateTime(at, locale),
          })}
        </p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Whether the channel's MCP calls may use the agent's own account. Only
 * turning it on again ends a guest's pause, and the server decides whether
 * that is allowed while guests remain, so a paused row always offers it and
 * shows the server's refusal.
 */
function AgentAccountRow({
  row,
  name,
  busy,
  refusalId,
  onChange,
}: {
  readonly row: Binding;
  readonly name: string;
  readonly busy: boolean;
  /** The refusal's id while it is this row's. */
  readonly refusalId: string | undefined;
  readonly onChange: (on: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <SettingRow
      title={t("slack.agentAccount.column")}
      actions={
        <>
          {refusalId ? (
            <Badge variant="red">{t("slack.listenRefused")}</Badge>
          ) : null}
          {guestPausedAt(row) ? (
            <RowAction
              aria-label={t("slack.agentAccount.resumeOf", { channel: name })}
              disabled={busy}
              onClick={() => onChange(true)}
            >
              {t("slack.agentAccount.resume")}
            </RowAction>
          ) : null}
          <Switch
            aria-label={t("slack.agentAccount.of", { channel: name })}
            checked={row.agent_account === true}
            aria-disabled={busy}
            aria-invalid={refusalId !== undefined}
            aria-describedby={refusalId}
            onCheckedChange={onChange}
          />
        </>
      }
    />
  );
}

function ChannelSkeleton() {
  const { t } = useI18n();
  return (
    <RowList
      variant="joined"
      framed={false}
      aria-busy="true"
      aria-label={t("slack.channelsLoading")}
    >
      {["first", "second"].map((key) => (
        <RowListItem key={key}>
          <div className="flex min-h-[calc(1.25rem+var(--werft-row-line-gap)+1rem)] w-full items-center">
            <Skeleton
              lines={2}
              className="w-full"
              label={t("slack.channelsLoading")}
            />
          </div>
        </RowListItem>
      ))}
    </RowList>
  );
}

export function SlackChannels({
  agentId,
  invite,
  notify,
  homeStep = false,
  slack,
  lockedApp = null,
  canRecheck = false,
  installed = true,
}: {
  readonly agentId: string;
  /** The line to paste in a channel to add the bot. */
  readonly invite: string;
  readonly notify: Notify;
  /**
   * Installed with no home yet: picking the home is the one action offered,
   * but channels already bound stay listed, with their emergency stop.
   */
  readonly homeStep?: boolean;
  /** The app's actions, for the lock's Recheck. */
  readonly slack: SlackApp;
  /**
   * The Slack app ID while Slack has not checked its Request URL, so no
   * channel would hear the bot. The lock is the tab's one notice of it.
   */
  readonly lockedApp?: string | null;
  /** This viewer may recheck: the address section offers it too. */
  readonly canRecheck?: boolean;
  /**
   * An active bot to invite. After a disconnect the tab keeps its layout,
   * but `/invite` would add a bot that hears nothing.
   */
  readonly installed?: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const key = slackKey(client, agentId);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);
  const [pickHome, setPickHome] = useState(false);
  const pickerOpener = useRef<HTMLButtonElement | null>(null);
  const lockAction = useRef<HTMLDivElement>(null);
  const locked = lockedApp !== null;
  const defaultReport = defaultReportOf(useSlackNotice(agentId).data?.rollout);
  const defaultReportNow = defaultReport
    ? t("slack.report.defaultNow", { mode: t(REPORT_LABEL[defaultReport]) })
    : null;
  // A lock that arrives with the picker open closes it.
  useEffect(() => {
    if (locked) setPicking(false);
  }, [locked]);
  const [notice, setNotice] = useState("");
  const [stopTarget, setStopTarget] = useState<EmergencyStopTarget>(null);
  // The channel whose settings are open, and the menu that opened them.
  const [opened, setOpened] = useState<string | null>(null);
  const settingsOpener = useRef<HTMLButtonElement | null>(null);
  const [names, setNames] = useState<
    Record<string, { readonly name: string; readonly member: boolean }>
  >({});
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 300);
    return () => clearTimeout(timer);
  }, [input]);
  const manages = useManagesAgent();
  const sharedAllowed = useMe()?.workspace?.settings;
  const bindings = useSlackBindings(agentId);
  const channels = useSlackChannels(agentId, query, manages);
  const update = useMutation({
    onMutate: () => setNotice(""),
    mutationFn: async (change: BindingChange) => {
      if ("edit" in change) await saveBinding(client, agentId, change.edit);
      else
        await bindChannel(client, agentId, {
          channelId: change.channelId,
          home: change.kind === "home",
          first: homeStep,
        });
    },
    onSuccess: async (_result, change) => {
      if (change.kind === "connect") notify(t("slack.channelConnected"));
      else
        setNotice(
          t(
            change.kind === "home"
              ? "slack.homeSaved"
              : change.kind === "report"
                ? "slack.reportSaved"
                : change.kind === "listen"
                  ? "agentSlack.listen.saved"
                  : change.kind === "account"
                    ? "slack.agentAccount.saved"
                    : change.kind === "no_home"
                      ? "slack.homeCleared"
                      : "slack.saved",
          ),
        );
      setPicking(false);
      await cache.invalidateQueries({ queryKey: [...key, "bindings"] });
    },
    onError: (failure, change) => {
      // The picker's FieldError already announces it.
      if (change.kind === "connect")
        notify(slackFailure(failure, t), { silent: true });
      // Slack may have shared the channel since it was read.
      if (change.kind === "listen")
        void cache.invalidateQueries({ queryKey: [...key, "bindings"] });
    },
  });
  // The server lets only the agent's own admins approve: a workspace admin
  // who is not one sees the row wait like anyone else.
  const canApprove = useAdministersAgent();
  const resolve = useMutation({
    onMutate: () => setNotice(""),
    mutationFn: ({
      row,
      decision,
    }: {
      readonly row: Binding;
      readonly decision: "approve" | "reject";
    }) =>
      unwrap(
        client.POST(`/v1/agents/{id}/slack-bindings/{binding_id}/${decision}`, {
          params: { path: { id: agentId, binding_id: row.id } },
          body: { revision: row.revision },
        }),
      ),
    onSuccess: (_result, { decision }) =>
      notify(
        t(decision === "approve" ? "slack.approved" : "agentSlack.rejected"),
      ),
    // A conflict means the row moved (left, resolved elsewhere): show it as it is.
    onSettled: () =>
      cache.invalidateQueries({ queryKey: [...key, "bindings"] }),
  });
  const refusalId = useId();
  const refusedRow = update.isError ? update.variables?.row : undefined;
  const failed = update.isError ? update.variables?.kind : undefined;
  const refusedUse =
    failed === "shared_tools" || failed === "shared_files" ? failed : null;
  // A refusal belongs to the one control whose save it refused.
  const refused = (row: Binding, kind: BindingChange["kind"]) =>
    refusedRow?.id === row.id && update.variables?.kind === kind;
  const rows =
    bindings.data?.items.filter((row) => row.surface_kind !== "dm") ?? [];
  // The picker's list is read a page at a time and leaves archived channels
  // out, so the names it did not bring come from a lookup by id. Slack tells
  // nothing of a deleted channel.
  const unnamedIds = rows.flatMap((row) =>
    row.status !== "gone" &&
    row.external_surface_id &&
    !names[row.external_surface_id]
      ? [row.external_surface_id]
      : [],
  );
  const lookedUpNames = useSlackChannelNames(
    agentId,
    unnamedIds,
    manages && !channels.isPending,
  );
  const home = rows.find((row) => row.home);
  const homeInfo = useSlackHome(agentId, home, manages);
  const listed = [
    ...new Map(
      channels.data?.pages.flatMap((page) =>
        page.items.map((item) => [item.id, item] as const),
      ) ?? [],
    ).values(),
  ];
  useEffect(() => {
    if (!channels.data) return;
    setNames((previous) => ({
      ...previous,
      ...Object.fromEntries(
        channels.data.pages.flatMap((page) =>
          page.items.map((item) => [
            item.id,
            { name: item.name, member: item.is_member },
          ]),
        ),
      ),
    }));
  }, [channels.data]);
  const readError = bindings.error ?? channels.error;
  const connectChannel = (channelId: string) => {
    if (locked) return;
    update.mutate({ kind: pickHome ? "home" : "connect", channelId });
  };
  const change = (row: Binding, mode: Binding["mode"], name: string) => {
    // Turning a stopped channel on again asks why, for the audit.
    if (mode === "on" && row.emergency_stop && !locked) {
      setStopTarget({ kind: "resume", row, name });
      return;
    }
    if (!update.isPending && !locked && row.external_surface_id)
      update.mutate({
        kind: "reaction",
        edit: {
          channel_id: row.external_surface_id,
          mode,
          // A channel that hears nothing is in use again by hearing
          // everything it may; otherwise only its own select sends `listen`,
          // so a channel the server moved to mention stays there.
          ...(mode === "on" && row.listen === "off"
            ? {
                listen: row.external_shared
                  ? ("mention" as const)
                  : ("free" as const),
              }
            : {}),
        },
      });
  };
  const edit = (
    kind: "report" | "listen" | "account" | SharedUse,
    row: Binding,
    name: string,
    changed: Omit<BindingEdit, "channel_id">,
  ) => {
    if (update.isPending || locked || !row.external_surface_id) return;
    update.mutate({
      kind,
      row: { id: row.id, name },
      edit: { channel_id: row.external_surface_id, ...changed },
    });
  };
  // Null picks none: the channel then reports as its agent's default.
  const changeReport = (
    row: Binding,
    name: string,
    reportMode: ReportMode | null,
  ) => {
    if (reportMode !== row.report_mode)
      edit("report", row, name, { report_mode: reportMode });
  };
  const changeListen = (row: Binding, name: string, listen: Listen) => {
    if (listen !== row.listen) edit("listen", row, name, { listen });
  };
  // On again is also how a guest's pause ends.
  const changeAccount = (row: Binding, name: string, on: boolean) =>
    edit("account", row, name, { agent_account: on });
  const homeArchived = (row: Binding) =>
    row.home &&
    (homeInfo?.archived === true || row.membership?.error === ARCHIVED_ERROR);
  const nameOf = (row: Binding): string => {
    const known = row.external_surface_id
      ? names[row.external_surface_id]
      : undefined;
    const lookedUp =
      lookedUpNames.data?.items.find(
        (item) => item.id === row.external_surface_id,
      ) ?? (row.home ? homeInfo : undefined);
    const archived =
      homeArchived(row) || row.membership?.error === ARCHIVED_ERROR;
    const name =
      known?.name ?? (lookedUp?.state === "known" ? lookedUp.name : undefined);
    if (name)
      return archived ? t("slack.archivedChannel", { name }) : `#${name}`;
    return t(
      row.surface_kind === "private_channel" ||
        (archived && lookedUp?.state === "unknown")
        ? "slack.privateChannel"
        : "slack.channelId",
      { id: row.external_surface_id ?? "" },
    );
  };
  /** The row's second line: what stops the channel, and what mends it. */
  const whyOf = (row: Binding, name: string): ReactNode => {
    if (row.status === "gone") return t("agentSlack.goneHint");
    if (row.status === "left")
      return (
        <span className="flex flex-wrap items-center gap-1">
          {t("agentSlack.leftHint")}
          <InviteCopy command={invite} notify={notify} />
        </span>
      );
    if (row.emergency_stop) return <EmergencyStopLine row={row} />;
    if (homeArchived(row)) return t("slack.homeArchivedWhy");
    const trouble = joinTroubleOf(row);
    if (trouble)
      return (
        <span className="flex">
          <JoinTrouble
            kind={trouble}
            error={row.membership?.error}
            name={name}
          />
        </span>
      );
    if (awaitsInvite(row, names[row.external_surface_id ?? ""]))
      return (
        <span className="flex flex-wrap items-center gap-1">
          <Badge variant="gray">{t("slack.privateInvite")}</Badge>
          <InviteCopy command={invite} notify={notify} />
        </span>
      );
    return row.external_shared && inUse(row)
      ? t(sharedChannelLine(row, sharedAllowed))
      : null;
  };
  const badgesOf = (row: Binding, name: string) => {
    const pausedAt = guestPausedAt(row);
    return (
      <>
        {row.surface_kind === "private_channel" ? (
          <VisibilityBadge isPrivate />
        ) : null}
        {row.external_shared ? (
          <Badge variant="gray">{t("sharedChannels.badge")}</Badge>
        ) : null}
        {row.home ? <Badge variant="gray">{t("slack.home")}</Badge> : null}
        {pausedAt ? <GuestPause at={pausedAt} name={name} /> : null}
        {row.status === "left" ? (
          <StatusText status="wait" className="text-control">
            {t("agentSlack.left")}
          </StatusText>
        ) : row.status === "gone" ? (
          <StatusText status="idle" className="text-control">
            {t("slack.gone")}
          </StatusText>
        ) : row.emergency_stop ? (
          <StatusText status="failed" className="text-control">
            {t("slack.emergencyStop.badge")}
          </StatusText>
        ) : null}
      </>
    );
  };
  // A left or gone binding takes no input and sends nothing, so a switch that
  // reads "on" would be a lie.
  const actionsOf = (row: Binding, name: string) =>
    manages && row.status === "gone" ? (
      <RemoveChannel
        agentId={agentId}
        bindingId={row.id}
        name={name}
        onDone={notify}
      />
    ) : !isLive(row) || !manages ? (
      <Text as="span" variant="sub">
        {t(
          !isLive(row)
            ? "slack.inactive"
            : inUse(row)
              ? "slack.on"
              : "slack.off",
        )}
      </Text>
    ) : (
      <>
        <RowMenu
          label={t("slack.channelMenu", { channel: name })}
          disabled={update.isPending}
        >
          {(close) => (
            <>
              <RowMenuItem
                onSelect={() => {
                  // What the last save said is another channel's.
                  update.reset();
                  setNotice("");
                  settingsOpener.current = close();
                  setOpened(row.id);
                }}
              >
                {t("slack.channelSettings")}
              </RowMenuItem>
              <RowMenuItem
                onSelect={() =>
                  setStopTarget({
                    kind: row.emergency_stop ? "resume" : "stop",
                    row,
                    name,
                    opener: close(),
                  })
                }
              >
                {t(
                  row.emergency_stop
                    ? "slack.emergencyStop.lift"
                    : "slack.emergencyStop.action",
                )}
              </RowMenuItem>
            </>
          )}
        </RowMenu>
        <Switch
          aria-label={t("slack.inUseOf", { channel: name })}
          checked={inUse(row)}
          aria-disabled={update.isPending}
          onCheckedChange={(checked) =>
            change(row, checked ? "on" : "off", name)
          }
        />
      </>
    );
  const waiting = rows.filter((row) => row.status === "pending_approval");
  const settled = rows.filter((row) => row.status !== "pending_approval");
  const openRow = locked
    ? undefined
    : settled.find((row) => row.id === opened && isLive(row));
  const openName = openRow ? nameOf(openRow) : "";
  const messages = (
    <>
      <output
        aria-live="polite"
        className={notice ? "text-control" : "sr-only"}
      >
        {notice}
      </output>
      {update.error ? (
        <div>
          <FieldError id={refusalId}>
            {refusedRow === undefined || refusedUse
              ? slackFailure(update.error, t)
              : update.variables?.kind === "account"
                ? t("slack.agentAccount.failed", {
                    channel: refusedRow.name,
                    reason: agentAccountRefusal(update.error, t),
                  })
                : t(
                    update.variables?.kind === "listen"
                      ? "agentSlack.listen.failed"
                      : "slack.reportFailed",
                    {
                      channel: refusedRow.name,
                      reason: slackFailure(update.error, t),
                    },
                  )}
          </FieldError>
        </div>
      ) : null}
      {/* FieldError is an alert, so a failed answer is announced too. */}
      {resolve.error ? (
        <div>
          <FieldError>{slackFailure(resolve.error, t)}</FieldError>
        </div>
      ) : null}
    </>
  );
  const actions =
    // Until the bindings load, it is not known which step this is.
    bindings.isPending || !manages || locked ? null : (
      <>
        <Button
          type="button"
          variant={homeStep ? "default" : "outline"}
          size="sm"
          onClick={(event) => {
            pickerOpener.current = event.currentTarget;
            setPickHome(true);
            setPicking(true);
          }}
        >
          {t(homeStep ? "slack.pickHome" : "slack.setHome")}
        </Button>
        {homeStep ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={(event) => {
              pickerOpener.current = event.currentTarget;
              setPickHome(false);
              setPicking(true);
            }}
          >
            <Plus aria-hidden="true" strokeWidth={1.5} />
            {t("slack.addChannel")}
          </Button>
        )}
      </>
    );
  const empty = !homeStep && bindings.isSuccess && rows.length === 0;
  // homeStep needs the bindings read, so rows here are the server's.
  const stepOnly = homeStep && rows.length === 0;
  return (
    <>
      <SettingsSection
        id={SECTION.channels}
        tabIndex={-1}
        className={SECTION_TARGET}
        titleAs="h3"
        title={t(stepOnly ? "slack.homeStep" : "slack.channels")}
        description={
          <>
            {homeStep ? <p className="m-0">{t("slack.homeStepHint")}</p> : null}
            {/* A channel's replies follow no session sharing. */}
            <p className="m-0">{t("slack.channelsAudience")}</p>
          </>
        }
        actions={actions}
        box={empty && !locked}
        rows={
          manages && installed ? (
            <InviteRow command={invite} notify={notify} />
          ) : undefined
        }
      >
        {/* Outside the lock: "verified" is said after the lock has gone. */}
        <Outcome slack={slack} at="channels" />
        {locked ? (
          <ChannelsLock
            appId={lockedApp}
            slack={canRecheck ? slack : null}
            action={lockAction}
          />
        ) : (
          <div className="flex min-w-0 flex-col gap-[var(--werft-space-block)]">
            {openRow ? null : messages}
            {/* The card above reports a failed bindings read. */}
            {channels.error ? (
              <LoadFailure
                error={channels.error}
                guidance={slackReason(channels.error, t)}
                kept={channels.data !== undefined}
                onRetry={() => void channels.refetch()}
              />
            ) : null}
            {stepOnly ? null : bindings.isPending ? (
              <ChannelSkeleton />
            ) : bindings.isError && !bindings.data ? null : empty ? (
              <div className="flex flex-col gap-1">
                <Text weight="medium">{t("slack.noConnectedChannels")}</Text>
                <Text variant="sub">{t("slack.addChannelHint")}</Text>
              </div>
            ) : (
              <>
                {waiting.length > 0 ? (
                  <ul
                    aria-label={t("slack.pendingApproval")}
                    className="m-0 flex list-none flex-col gap-2 p-0"
                  >
                    {waiting.map((row) => {
                      const name = nameOf(row);
                      return (
                        <li
                          key={row.id}
                          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card bg-muted px-3 py-2.5 text-control"
                        >
                          <div className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-2 gap-y-1">
                            <StatusText status="wait">
                              {t("slack.pendingApproval")}
                            </StatusText>
                            <ChannelName>{name}</ChannelName>
                            {badgesOf(row, name)}
                            <Text as="span" variant="sub">
                              {t("slack.pendingApprovalHint")}
                            </Text>
                          </div>
                          {canApprove ? (
                            <div className="ml-auto flex gap-2">
                              {DECISIONS.map((one) => (
                                <Button
                                  key={one.decision}
                                  type="button"
                                  size="sm"
                                  variant={one.variant}
                                  aria-label={t(one.of, { channel: name })}
                                  disabled={resolve.isPending}
                                  onClick={() =>
                                    resolve.mutate({
                                      row,
                                      decision: one.decision,
                                    })
                                  }
                                >
                                  {t(one.label)}
                                </Button>
                              ))}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {settled.length > 0 ? (
                  <RowList
                    variant="joined"
                    aria-label={t("slack.connectedChannels")}
                  >
                    {settled.map((row) => {
                      const name = nameOf(row);
                      return (
                        <SettingRow
                          key={row.id}
                          // As tall with one line as with two.
                          className="min-h-[calc(--spacing(10)+var(--werft-row-line-gap)+2*var(--werft-row-padding-y))]"
                          title={<ChannelName>{name}</ChannelName>}
                          badge={badgesOf(row, name)}
                          description={whyOf(row, name)}
                          actions={actionsOf(row, name)}
                        />
                      );
                    })}
                  </RowList>
                ) : null}
              </>
            )}
          </div>
        )}
      </SettingsSection>
      <EmergencyStopDialog
        agentId={agentId}
        target={stopTarget}
        onClose={() => setStopTarget(null)}
        onDone={setNotice}
      />
      <ChannelSettingsWindow
        title={t("slack.channelSettingsOf", { channel: openName })}
        note={
          openRow?.external_shared ? t("sharedChannels.mentionsOnly") : null
        }
        open={openRow !== undefined}
        opener={settingsOpener}
        onClose={() => setOpened(null)}
      >
        {openRow ? (
          <>
            {messages}
            {/* The window has its own margin. */}
            <RowList variant="joined" framed={false} className="[&>li]:px-0">
              {openRow.external_shared ? null : (
                <ListenRow
                  row={openRow}
                  name={openName}
                  busy={update.isPending}
                  refusalId={refused(openRow, "listen") ? refusalId : undefined}
                  onChange={(listen) => changeListen(openRow, openName, listen)}
                />
              )}
              <ReportRow
                row={openRow}
                name={openName}
                defaultNow={defaultReportNow}
                busy={update.isPending}
                refusalId={refused(openRow, "report") ? refusalId : undefined}
                onChange={(mode) => changeReport(openRow, openName, mode)}
              />
              {openRow.external_shared ? (
                <SharedUseRows
                  row={openRow}
                  allowed={sharedAllowed}
                  busy={update.isPending}
                  refused={refusedUse}
                  refusalId={refusalId}
                  onChange={(use, on) =>
                    edit(use, openRow, openName, { [use]: on })
                  }
                />
              ) : // An older server sends no switch and would refuse one.
              openRow.agent_account === undefined ? null : (
                <AgentAccountRow
                  row={openRow}
                  name={openName}
                  busy={update.isPending}
                  refusalId={
                    refused(openRow, "account") ? refusalId : undefined
                  }
                  onChange={(on) => changeAccount(openRow, openName, on)}
                />
              )}
            </RowList>
            {openRow.external_shared ? (
              <SharedUseLink allowed={sharedAllowed} />
            ) : null}
          </>
        ) : null}
      </ChannelSettingsWindow>
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent
          closeLabel={t("common.close")}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (locked
              ? lockAction.current?.querySelector<HTMLElement>("a, button")
              : pickerOpener.current
            )?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {t(pickHome ? "slack.setHome" : "slack.addChannel")}
            </DialogTitle>
            <DialogDescription>{t("slack.joinHintAuto")}</DialogDescription>
          </DialogHeader>
          {readError ? (
            // An alert even before any result: a full failure state does not
            // fit inside the dialog.
            <LoadFailure
              error={readError}
              guidance={slackReason(readError, t)}
              kept
              onRetry={() => {
                for (const read of [bindings, channels])
                  if (read.isError) void read.refetch();
              }}
            />
          ) : null}
          {update.error ? (
            <FieldError>{slackFailure(update.error, t)}</FieldError>
          ) : null}
          <Field>
            <FieldLabel>{t("slack.search")}</FieldLabel>
            <Input
              value={input}
              maxLength={80}
              onChange={(event) => setInput(event.target.value)}
            />
          </Field>
          <div
            className="max-h-80 overflow-y-auto"
            aria-busy={channels.isFetching || input.trim() !== query}
          >
            {pickHome && home?.external_surface_id ? (
              <RowList variant="joined" className="mb-2">
                <SettingRow
                  title={t("slack.noHome")}
                  description={t("slack.noHomeHint")}
                  actions={
                    <RowAction
                      disabled={update.isPending}
                      onClick={() =>
                        update.mutate({
                          kind: "no_home",
                          edit: {
                            channel_id: home.external_surface_id,
                            home: false,
                          },
                        })
                      }
                    >
                      {t("slack.clearHome")}
                    </RowAction>
                  }
                />
              </RowList>
            ) : null}
            {listed.length > 0 ? (
              <RowList variant="joined">
                {listed.map((channel) => {
                  const bound = rows.find(
                    (row) => row.external_surface_id === channel.id,
                  );
                  const trouble = joinTroubleOf(bound);
                  return (
                    <SettingRow
                      key={channel.id}
                      title={<ChannelName>{`#${channel.name}`}</ChannelName>}
                      description={
                        trouble ? (
                          <JoinTrouble
                            kind={trouble}
                            error={bound?.membership?.error}
                            name={`#${channel.name}`}
                          />
                        ) : awaitsInvite(bound, {
                            private: channel.is_private,
                            member: channel.is_member,
                          }) ? (
                          <span className="flex flex-wrap items-center gap-1">
                            <Badge variant="gray">
                              {t("slack.privateInvite")}
                            </Badge>
                            <InviteCopy command={invite} notify={notify} />
                          </span>
                        ) : undefined
                      }
                      actions={
                        <span className="flex items-center gap-2">
                          <VisibilityBadge isPrivate={channel.is_private} />
                          <RowAction
                            aria-label={t(
                              pickHome
                                ? "slack.channelHome"
                                : "slack.channelConnect",
                              {
                                channel: `#${channel.name}`,
                              },
                            )}
                            disabled={
                              update.isPending ||
                              !bindings.isSuccess ||
                              channels.isPlaceholderData ||
                              input.trim() !== query ||
                              // The server refuses a home on a binding the bot left
                              // or one whose channel Slack deleted.
                              (pickHome &&
                                rows.some(
                                  (row) =>
                                    row.external_surface_id === channel.id &&
                                    (row.status === "left" ||
                                      row.status === "gone"),
                                )) ||
                              (!pickHome &&
                                rows.some(
                                  (row) =>
                                    row.external_surface_id === channel.id,
                                ))
                            }
                            onClick={() => connectChannel(channel.id)}
                          >
                            {t(pickHome ? "slack.setHome" : "slack.add")}
                          </RowAction>
                        </span>
                      }
                    />
                  );
                })}
              </RowList>
            ) : null}
            {channels.isSuccess && listed.length === 0 ? (
              <p>{t("slack.noChannels")}</p>
            ) : null}
            {channels.data?.pages.some(
              (page) => page.stale || page.truncated,
            ) ? (
              <p className="text-muted-foreground">{t("slack.partial")}</p>
            ) : null}
            {channels.hasNextPage ? (
              <Button
                type="button"
                variant="outline"
                disabled={channels.isFetching}
                onClick={() => void channels.fetchNextPage()}
              >
                {t("slack.more")}
              </Button>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// A channel that hears nothing is not in use, whatever its mode says.
const inUse = (row: Binding) => row.mode !== "off" && row.listen !== "off";

/** The `/invite` line, for any channel the bot should join. */
function InviteRow({
  command,
  notify,
}: {
  readonly command: string;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  return (
    <SettingRow
      title={t("slack.inviteTitle")}
      description={t("slack.inviteHint")}
      // On a refused copy the reader selects this line by hand.
      meta={<Code>{command}</Code>}
      actions={
        <CopyButton
          value={command}
          variant="outline"
          size="sm"
          aria-label={t("slack.copyInvite")}
          label={t("slack.copy")}
          icon="copy"
          iconClassName="stroke-[1.5]"
          onResult={(ok) =>
            notify(t(ok ? "slack.copied" : "slack.copyInviteFailed"))
          }
        />
      }
    />
  );
}

/**
 * The tab's one notice that Slack has not checked the Request URL, in place
 * of the channels: Recheck here first, then Slack's own Verify.
 */
function ChannelsLock({
  appId,
  slack,
  action,
}: {
  readonly appId: string;
  /** The app, when this viewer may recheck it. */
  readonly slack: SlackApp | null;
  readonly action: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const bodyId = useId();
  // Runs before React detaches the card: focus in it would fall to <body>.
  useLayoutEffect(
    () => () => {
      if (action.current?.contains(document.activeElement))
        document
          .getElementById(SECTION.channels)
          ?.focus({ preventScroll: true });
    },
    [action],
  );
  return (
    <Alert
      ref={action}
      variant="amber"
      role="group"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
    >
      <AlertTitle id={titleId}>{t("slack.channelsLocked.title")}</AlertTitle>
      <AlertDescription id={bodyId}>
        {t(
          slack
            ? "slack.channelsLocked.bodyRecheck"
            : "slack.channelsLocked.body",
        )}
      </AlertDescription>
      {slack ? <RecheckError slack={slack} site="channels" /> : null}
      <AlertActions>
        {slack ? <RecheckButton slack={slack} site="channels" /> : null}
        <Link
          href={eventSubscriptionsUrl(appId)}
          target="_blank"
          newTabLabel={t("slack.newTab")}
          underline="always"
        >
          {t("slack.channelsLocked.open")}
        </Link>
      </AlertActions>
    </Alert>
  );
}
