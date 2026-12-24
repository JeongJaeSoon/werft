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
  SettingRow,
  SettingsSection,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import {
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  useAdministersAgent,
  useManagesAgent,
} from "../../../components/agent-access.tsx";
import { LoadFailure } from "../../../components/load-failure.tsx";
import {
  PHONE_LINE,
  PHONE_ROW,
  WRAPPED_CELL,
} from "../../../components/stacked-cells.ts";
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
  EmergencyStopDialog,
  EmergencyStopLine,
  type EmergencyStopTarget,
} from "./emergency-stop.tsx";
import {
  slackKey,
  useSlackBindings,
  useSlackChannelNames,
  useSlackChannels,
  useSlackNotice,
} from "./queries.ts";
import {
  type Binding,
  type BindingChange,
  eventSubscriptionsUrl,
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

/** The badge, why the join failed (with Slack's code), and how to retry. */
function JoinTrouble({
  kind,
  error,
}: {
  readonly kind: keyof typeof JOIN_TROUBLE;
  readonly error: string | null | undefined;
}) {
  const { t } = useI18n();
  const copy = JOIN_TROUBLE[kind];
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <Badge variant={copy.variant}>{t(copy.badge)}</Badge>
      <Text as="span" variant="sub" className="[overflow-wrap:anywhere]">
        {error
          ? `${t(copy.why)} ${t("slack.slackErrorCode", { code: error })}`
          : t(copy.why)}
      </Text>
      <Text as="span" variant="sub">
        {t(copy.retry)}
      </Text>
    </span>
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
// long option label would push the card wider; let the wrapper shrink instead.
const SELECT_CELL =
  "flex min-w-0 max-w-full items-center gap-2 [&>[data-slot=native-select-wrapper]]:min-w-0";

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
    label: "slack.approve",
    of: "slack.approveChannel",
  },
  {
    decision: "reject",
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
 * What a channel is listened to for: every message, or mentions only. Under a
 * channel moved to mentions, who moved it and when, since Slack's own button
 * moves it too.
 */
function ListenCell({
  row,
  name,
  editable,
  busy,
  refusalId,
  onChange,
}: {
  readonly row: Binding;
  readonly name: string;
  readonly editable: boolean;
  readonly busy: boolean;
  /** The refusal of this row's last pick, when there is one. */
  readonly refusalId: string | undefined;
  readonly onChange: (listen: Listen) => void;
}) {
  const { t, locale } = useI18n();
  const sharedId = useId();
  if (!editable)
    return (
      <Text as="span" variant="sub">
        {t(LISTEN_LABEL[row.listen])}
      </Text>
    );
  const shared = row.external_shared === true;
  const changed = row.listen === "mention" ? row.listen_changed : null;
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <span className={SELECT_CELL}>
        <NativeSelect
          size="sm"
          className="w-auto max-w-full"
          aria-label={t("agentSlack.listen.of", { channel: name })}
          value={row.listen}
          aria-disabled={busy}
          aria-invalid={refusalId !== undefined}
          aria-describedby={refusalId ?? (shared ? sharedId : undefined)}
          onChange={(event) => onChange(event.target.value as Listen)}
        >
          {/* The server refuses every message of a channel other
              organizations read. */}
          <NativeSelectOption value="free" disabled={shared}>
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
      {shared ? (
        <Text as="span" id={sharedId} variant="sub">
          {t("agentSlack.listen.sharedOnly")}
        </Text>
      ) : null}
      {changed ? (
        // It wraps instead of taking the channel's room.
        <Text as="span" variant="sub" className="md:w-36">
          {t(CHANGED[changed.via][changed.by_name === null ? "anon" : "by"], {
            name: changed.by_name ?? "",
          })}
          {" · "}
          {new Intl.DateTimeFormat(
            locale,
            Date.now() - Date.parse(changed.at) < WEEK_MS
              ? { weekday: "long" }
              : { month: "short", day: "numeric" },
          ).format(new Date(changed.at))}
        </Text>
      ) : null}
    </span>
  );
}

function VisibilityBadge({ isPrivate }: { readonly isPrivate: boolean }) {
  const { t } = useI18n();
  return (
    <Badge variant={isPrivate ? "gray" : "green"}>
      {t(isPrivate ? "slack.private" : "slack.public")}
    </Badge>
  );
}

// A Slack channel name has no break point, so a long one must be allowed to
// break anywhere or it runs under the tag in the right column.
function ChannelName({ children }: { readonly children: string }) {
  return <span className="[overflow-wrap:anywhere]">{children}</span>;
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
function AgentAccountCell({
  row,
  name,
  manages,
  busy,
  refusalId,
  onChange,
}: {
  readonly row: Binding;
  readonly name: string;
  readonly manages: boolean;
  readonly busy: boolean;
  /** The refusal's id while it is this row's. */
  readonly refusalId: string | undefined;
  readonly onChange: (on: boolean) => void;
}) {
  const { t } = useI18n();
  const on = row.agent_account === true;
  const pausedAt = guestPausedAt(row);
  const pause = pausedAt ? <GuestPause at={pausedAt} name={name} /> : null;
  if (!manages)
    return (
      <span className="flex flex-wrap items-center gap-2">
        <Text as="span" variant="sub">
          {t(on ? "slack.on" : "slack.off")}
        </Text>
        {pause}
      </span>
    );
  return (
    <span className="flex flex-wrap items-center gap-2 md:flex-col md:items-start md:gap-1">
      <span className="inline-flex flex-none items-center gap-2">
        <Switch
          aria-label={t("slack.agentAccount.of", { channel: name })}
          checked={on}
          aria-disabled={busy}
          aria-invalid={refusalId !== undefined}
          aria-describedby={refusalId}
          onCheckedChange={onChange}
        />
        {pause}
      </span>
      {pausedAt ? (
        <RowAction
          aria-label={t("slack.agentAccount.resumeOf", { channel: name })}
          disabled={busy}
          onClick={() => onChange(true)}
        >
          {t("slack.agentAccount.resume")}
        </RowAction>
      ) : null}
      {refusalId ? (
        <Badge variant="red">{t("slack.listenRefused")}</Badge>
      ) : null}
    </span>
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
  const defaultReportLabel = defaultReport
    ? t("slack.report.default", { mode: t(REPORT_LABEL[defaultReport]) })
    : t("slack.report.defaultPlain");
  // A lock that arrives with the picker open closes it.
  useEffect(() => {
    if (locked) setPicking(false);
  }, [locked]);
  const [notice, setNotice] = useState("");
  const [stopTarget, setStopTarget] = useState<EmergencyStopTarget>(null);
  const [names, setNames] = useState<
    Record<string, { readonly name: string; readonly member: boolean }>
  >({});
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 300);
    return () => clearTimeout(timer);
  }, [input]);
  const manages = useManagesAgent();
  const bindings = useSlackBindings(agentId);
  const channels = useSlackChannels(agentId, query, manages);
  const update = useMutation({
    onMutate: () => setNotice(""),
    mutationFn: ({ body }: BindingChange) =>
      unwrap(
        client.PUT("/v1/agents/{id}/slack-bindings", {
          params: { path: { id: agentId } },
          body,
        }),
      ),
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
  // A refusal belongs to the one control whose save it refused.
  const refused = (row: Binding, kind: BindingChange["kind"]) =>
    refusedRow?.id === row.id && update.variables?.kind === kind;
  const rows =
    bindings.data?.items.filter((row) => row.surface_kind !== "dm") ?? [];
  // Slack's channel list leaves an archived channel out, so its name comes
  // from a lookup by id.
  const archivedIds = rows.flatMap((row) =>
    row.membership?.error === ARCHIVED_ERROR &&
    row.external_surface_id &&
    !names[row.external_surface_id]
      ? [row.external_surface_id]
      : [],
  );
  const archivedNames = useSlackChannelNames(agentId, archivedIds);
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
    const row = rows.find((item) => item.external_surface_id === channelId);
    update.mutate({
      kind: pickHome ? "home" : "connect",
      body: {
        channel_id: channelId,
        // The first home is always in use, even a channel someone switched off.
        mode: row && !homeStep ? row.mode : "on",
        home: pickHome || (row?.home ?? false),
        ...(row ? { ceiling: row.ceiling } : {}),
      },
    });
  };
  const change = (row: Binding, mode: Binding["mode"], name: string) => {
    // Turning a stopped channel on again asks why, for the audit.
    if (mode === "on" && row.emergency_stop && !locked) {
      setStopTarget({ kind: "resume", row, name });
      return;
    }
    if (!update.isPending && !locked)
      update.mutate({
        kind: "reaction",
        body: {
          channel_id: row.external_surface_id,
          mode,
          // A channel that hears nothing is in use again by hearing
          // everything; otherwise only its own select sends `listen`, so a
          // channel the server moved to mention stays there.
          ...(mode === "on" && row.listen === "off"
            ? { listen: "free" as const }
            : {}),
          home: row.home,
          ceiling: row.ceiling,
        },
      });
  };
  // Null picks none: the channel then reports as its agent's default.
  const changeReport = (
    row: Binding,
    name: string,
    reportMode: ReportMode | null,
  ) => {
    if (update.isPending || locked || reportMode === row.report_mode) return;
    update.mutate({
      kind: "report",
      row: { id: row.id, name },
      body: {
        channel_id: row.external_surface_id,
        mode: row.mode,
        report_mode: reportMode,
        home: row.home,
        ceiling: row.ceiling,
      },
    });
  };
  const changeListen = (row: Binding, name: string, listen: Listen) => {
    if (update.isPending || locked || listen === row.listen) return;
    update.mutate({
      kind: "listen",
      row: { id: row.id, name },
      body: {
        channel_id: row.external_surface_id,
        mode: row.mode,
        listen,
        home: row.home,
        ceiling: row.ceiling,
      },
    });
  };
  // On again is also how a guest's pause ends.
  const changeAccount = (row: Binding, name: string, on: boolean) => {
    if (update.isPending || locked) return;
    update.mutate({
      kind: "account",
      row: { id: row.id, name },
      body: {
        channel_id: row.external_surface_id,
        mode: row.mode,
        agent_account: on,
        home: row.home,
        ceiling: row.ceiling,
      },
    });
  };
  // An older server sends no switch and would refuse one in a save.
  const accountKnown = rows.some((row) => row.agent_account !== undefined);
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
            <output
              aria-live="polite"
              className={notice ? "text-control" : "sr-only"}
            >
              {notice}
            </output>
            {/* The card above reports a failed bindings read. */}
            {channels.error ? (
              <LoadFailure
                error={channels.error}
                guidance={slackReason(channels.error, t)}
                kept={channels.data !== undefined}
                onRetry={() => void channels.refetch()}
              />
            ) : null}
            {update.error ? (
              <div>
                <FieldError id={refusalId}>
                  {refusedRow === undefined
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
            {stepOnly ? null : bindings.isPending ? (
              <ChannelSkeleton />
            ) : bindings.isError && !bindings.data ? null : empty ? (
              <div className="flex flex-col gap-1">
                <Text weight="medium">{t("slack.noConnectedChannels")}</Text>
                <Text variant="sub">{t("slack.addChannelHint")}</Text>
              </div>
            ) : (
              <TableContainer label={t("slack.channels")} framed>
                <Table aria-label={t("slack.channels")} stackOnPhone>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col" ratio={1}>
                        {t("slack.channelColumn")}
                      </TableHead>
                      <TableHead scope="col" ratio={0}>
                        {t("agentSlack.listen.column")}
                      </TableHead>
                      <TableHead scope="col" ratio={0}>
                        {t("slack.reportColumn")}
                      </TableHead>
                      {accountKnown ? (
                        <TableHead scope="col" ratio={0}>
                          {t("slack.agentAccount.column")}
                        </TableHead>
                      ) : null}
                      <TableHead scope="col" ratio={0} variant="actions">
                        {t("slack.useColumn")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => {
                      const known = row.external_surface_id
                        ? names[row.external_surface_id]
                        : undefined;
                      const archivedName =
                        row.membership?.error === ARCHIVED_ERROR
                          ? (known?.name ??
                            archivedNames.data?.items.find(
                              (item) =>
                                item.id === row.external_surface_id &&
                                item.state === "known",
                            )?.name)
                          : undefined;
                      const name = archivedName
                        ? t("slack.archivedChannel", { name: archivedName })
                        : known
                          ? `#${known.name}`
                          : t("slack.channelId", {
                              id: row.external_surface_id ?? "",
                            });
                      const trouble = joinTroubleOf(row);
                      const meta =
                        row.status === "gone" ? (
                          <Text as="span" variant="sub">
                            {t("agentSlack.goneHint")}
                          </Text>
                        ) : row.status === "left" ? (
                          <span className="flex flex-wrap items-center gap-1">
                            <Text as="span" variant="sub">
                              {t("agentSlack.leftHint")}
                            </Text>
                            <InviteCopy command={invite} notify={notify} />
                          </span>
                        ) : row.status === "pending_approval" ? (
                          <Text as="span" variant="sub">
                            {t("slack.pendingApprovalHint")}
                          </Text>
                        ) : row.emergency_stop ? (
                          <EmergencyStopLine row={row} />
                        ) : trouble ? (
                          <JoinTrouble
                            kind={trouble}
                            error={row.membership?.error}
                          />
                        ) : awaitsInvite(row, known) ? (
                          <span className="flex flex-wrap items-center gap-1">
                            <Badge variant="gray">
                              {t("slack.privateInvite")}
                            </Badge>
                            <InviteCopy command={invite} notify={notify} />
                          </span>
                        ) : null;
                      return (
                        <TableRow key={row.id} className={PHONE_ROW}>
                          <TableCell
                            className={`${PHONE_LINE} whitespace-normal py-3`}
                          >
                            <div className="flex min-w-0 flex-col gap-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <Text as="span" weight="medium">
                                  <ChannelName>{name}</ChannelName>
                                </Text>
                                <VisibilityBadge
                                  isPrivate={
                                    row.surface_kind === "private_channel"
                                  }
                                />
                                {row.home ? (
                                  <Badge variant="gray">
                                    {t("slack.home")}
                                  </Badge>
                                ) : null}
                                {row.emergency_stop ? (
                                  <Badge variant="red">
                                    {t("slack.emergencyStop.badge")}
                                  </Badge>
                                ) : null}
                                {row.status === "pending_approval" ? (
                                  <Badge variant="amber">
                                    {t("slack.pendingApproval")}
                                  </Badge>
                                ) : row.status === "left" ? (
                                  <Badge variant="red">
                                    {t("agentSlack.left")}
                                  </Badge>
                                ) : row.status === "gone" ? (
                                  <Badge variant="red">{t("slack.gone")}</Badge>
                                ) : null}
                              </div>
                              {meta}
                            </div>
                          </TableCell>
                          <TableCell
                            keepOnPhone
                            className={WRAPPED_CELL}
                            data-label={t("agentSlack.listen.column")}
                          >
                            <ListenCell
                              row={row}
                              name={name}
                              editable={
                                manages &&
                                row.status !== "left" &&
                                row.status !== "gone"
                              }
                              busy={update.isPending}
                              refusalId={
                                refused(row, "listen") ? refusalId : undefined
                              }
                              onChange={(listen) =>
                                changeListen(row, name, listen)
                              }
                            />
                          </TableCell>
                          <TableCell
                            keepOnPhone
                            className={PHONE_LINE}
                            data-label={t("slack.reportColumn")}
                          >
                            {manages &&
                            row.status !== "left" &&
                            row.status !== "gone" ? (
                              <span className={SELECT_CELL}>
                                <NativeSelect
                                  size="sm"
                                  className="w-auto max-w-full"
                                  aria-label={t("slack.reportOf", {
                                    channel: name,
                                  })}
                                  value={row.report_mode ?? REPORT_DEFAULT}
                                  aria-disabled={update.isPending}
                                  aria-invalid={refused(row, "report")}
                                  aria-describedby={
                                    refused(row, "report")
                                      ? refusalId
                                      : undefined
                                  }
                                  onChange={(event) =>
                                    changeReport(
                                      row,
                                      name,
                                      event.target.value === REPORT_DEFAULT
                                        ? null
                                        : (event.target.value as ReportMode),
                                    )
                                  }
                                >
                                  <NativeSelectOption value={REPORT_DEFAULT}>
                                    {defaultReportLabel}
                                  </NativeSelectOption>
                                  {REPORT_MODES.map((value) => (
                                    <NativeSelectOption
                                      key={value}
                                      value={value}
                                    >
                                      {t(REPORT_LABEL[value])}
                                    </NativeSelectOption>
                                  ))}
                                </NativeSelect>
                                {refused(row, "report") ? (
                                  <Badge variant="red">
                                    {t("slack.listenRefused")}
                                  </Badge>
                                ) : null}
                              </span>
                            ) : (
                              <Text as="span" variant="sub">
                                {row.report_mode
                                  ? t(REPORT_LABEL[row.report_mode])
                                  : defaultReportLabel}
                              </Text>
                            )}
                          </TableCell>
                          {accountKnown ? (
                            <TableCell
                              keepOnPhone
                              className={PHONE_LINE}
                              data-label={t("slack.agentAccount.column")}
                            >
                              <AgentAccountCell
                                row={row}
                                name={name}
                                manages={
                                  manages &&
                                  row.status !== "left" &&
                                  row.status !== "gone"
                                }
                                busy={update.isPending}
                                refusalId={
                                  refused(row, "account")
                                    ? refusalId
                                    : undefined
                                }
                                onChange={(on) => changeAccount(row, name, on)}
                              />
                            </TableCell>
                          ) : null}
                          <TableCell
                            keepOnPhone
                            variant="actions"
                            className={`${PHONE_LINE} max-md:text-left`}
                            data-label={t("slack.useColumn")}
                          >
                            {
                              // A left or gone binding takes no input and sends
                              // nothing, so a switch that reads "on" would be a lie.
                              row.status === "left" || row.status === "gone" ? (
                                <Text as="span" variant="sub">
                                  {t("slack.inactive")}
                                </Text>
                              ) : manages ? (
                                <div className="flex items-center gap-2 max-md:flex-wrap md:justify-end">
                                  {row.status === "pending_approval" &&
                                  canApprove
                                    ? DECISIONS.map((one) => (
                                        <RowAction
                                          key={one.decision}
                                          aria-label={t(one.of, {
                                            channel: name,
                                          })}
                                          disabled={resolve.isPending}
                                          onClick={() =>
                                            resolve.mutate({
                                              row,
                                              decision: one.decision,
                                            })
                                          }
                                        >
                                          {t(one.label)}
                                        </RowAction>
                                      ))
                                    : null}
                                  <Switch
                                    aria-label={t("slack.inUseOf", {
                                      channel: name,
                                    })}
                                    checked={inUse(row)}
                                    aria-disabled={update.isPending}
                                    onCheckedChange={(checked) =>
                                      change(row, checked ? "on" : "off", name)
                                    }
                                  />
                                  {row.emergency_stop ? null : (
                                    <RowAction
                                      aria-label={t(
                                        "slack.emergencyStop.actionOf",
                                        { channel: name },
                                      )}
                                      disabled={update.isPending}
                                      onClick={() =>
                                        setStopTarget({
                                          kind: "stop",
                                          row,
                                          name,
                                        })
                                      }
                                    >
                                      {t("slack.emergencyStop.action")}
                                    </RowAction>
                                  )}
                                </div>
                              ) : (
                                <Text as="span" variant="sub">
                                  {t(inUse(row) ? "slack.on" : "slack.off")}
                                </Text>
                              )
                            }
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </TableContainer>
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
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent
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
