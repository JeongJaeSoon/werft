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
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  Input,
  Link,
  NativeSelect,
  NativeSelectOption,
  RowAction,
  RowList,
  RowListItem,
  SettingRow,
  SettingsSection,
  Skeleton,
  Switch,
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

const LISTEN_LABEL = {
  free: "slack.listen.free",
  mention: "slack.listen.mention",
  off: "slack.listen.off",
} as const satisfies Record<Binding["listen"], MessageKey>;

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
  const reason = reasonCodeOf(error);
  if (reason === "agent_account_external_shared")
    return t("slack.agentAccount.external");
  if (reason === "sharing_unknown")
    return t("slack.agentAccount.sharingUnknown");
  return slackFailure(error, t);
}

/** When a guest paused the channel's agent account; null while it is not. */
function guestPausedAt(row: Binding): string | null {
  return row.agent_account === true
    ? (row.agent_account_guest_paused_at ?? null)
    : null;
}

/** The pause as the channel's own state, beside its other badges. */
function GuestPauseLine({ at }: { readonly at: string }) {
  const { t, locale } = useI18n();
  return (
    <Text as="span" variant="sub">
      {t("slack.agentAccount.pausedAt", {
        at: formatTableDateTime(at, locale),
      })}
    </Text>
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
  if (!manages)
    return (
      <Text as="span" variant="sub">
        {t(on ? "slack.on" : "slack.off")}
      </Text>
    );
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Switch
        aria-label={t("slack.agentAccount.of", { channel: name })}
        checked={on}
        aria-disabled={busy}
        aria-invalid={refusalId !== undefined}
        aria-describedby={refusalId}
        onCheckedChange={onChange}
      />
      {guestPausedAt(row) ? (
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
  const rollout = useSlackNotice(agentId).data?.rollout;
  // Said only once the switch is known to be off, so it never flashes on load.
  const switchOff = rollout === "off";
  const defaultReport = defaultReportOf(rollout);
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
    onSuccess: async (result, change) => {
      if (change.kind === "connect") notify(t("slack.channelConnected"));
      else
        setNotice(
          t(
            change.kind === "home"
              ? "slack.homeSaved"
              : change.kind === "report"
                ? "slack.reportSaved"
                : change.kind === "account"
                  ? "slack.agentAccount.saved"
                  : change.kind !== "listen"
                    ? "slack.saved"
                    : (result.dropped_buffered ?? 0) > 0
                      ? "slack.listenSavedDropped"
                      : "slack.listenSaved",
          ),
        );
      setPicking(false);
      await cache.invalidateQueries({ queryKey: [...key, "bindings"] });
    },
    onError: (failure, change) => {
      // The picker's FieldError already announces it.
      if (change.kind === "connect")
        notify(slackFailure(failure, t), { silent: true });
    },
  });
  // The server lets only the agent's own admins approve: a workspace admin
  // who is not one sees the row wait like anyone else.
  const canApprove = useAdministersAgent();
  const approve = useMutation({
    onMutate: () => setNotice(""),
    mutationFn: (row: Binding) =>
      unwrap(
        client.POST("/v1/agents/{id}/slack-bindings/{binding_id}/approve", {
          params: { path: { id: agentId, binding_id: row.id } },
          body: { revision: row.revision },
        }),
      ),
    onSuccess: () => notify(t("slack.approved")),
    // A conflict means the row moved (left, approved elsewhere): show it as it is.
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
          home: row.home,
          ceiling: row.ceiling,
        },
      });
  };
  // The one write that carries `listen`: every other one leaves it out, so a
  // channel the server moved to mention is never put back to free.
  const changeListen = (
    row: Binding,
    name: string,
    listen: Binding["listen"],
  ) => {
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
        title={t(stepOnly ? "slack.homeStep" : "slack.connectedChannels")}
        description={
          <>
            {homeStep ? <p className="m-0">{t("slack.homeStepHint")}</p> : null}
            {/* A channel's replies follow no session sharing. */}
            <p className="m-0">{t("slack.channelsAudience")}</p>
            {switchOff ? <p className="m-0">{t("slack.listenHint")}</p> : null}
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
                  {refusedRow && update.variables?.kind === "report"
                    ? t("slack.reportFailed", {
                        channel: refusedRow.name,
                        reason: slackFailure(update.error, t),
                      })
                    : refusedRow && update.variables?.kind === "account"
                      ? t("slack.agentAccount.failed", {
                          channel: refusedRow.name,
                          reason: agentAccountRefusal(update.error, t),
                        })
                      : refusedRow
                        ? t(
                            reasonCodeOf(update.error) ===
                              "external_shared_channel"
                              ? "slack.listenExternalShared"
                              : "slack.listenFailed",
                            {
                              channel: refusedRow.name,
                              reason: slackFailure(update.error, t),
                            },
                          )
                        : slackFailure(update.error, t)}
                </FieldError>
              </div>
            ) : null}
            {/* FieldError is an alert, so a failed approval is announced too. */}
            {approve.error ? (
              <div>
                <FieldError>{slackFailure(approve.error, t)}</FieldError>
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
              <GridTable
                aria-label={t("slack.connectedChannels")}
                columns={accountKnown ? ACCOUNT_COLUMNS : COLUMNS}
                align={
                  accountKnown
                    ? ["start", "start", "start", "start", "end"]
                    : ["start", "start", "start", "end"]
                }
                // On a phone each channel is a card: four columns do not fit.
                narrowAt={640}
                narrowCards
                framed
              >
                <GridTableHeader>
                  <GridTableColumnHeader>
                    {t("slack.channelColumn")}
                  </GridTableColumnHeader>
                  <GridTableColumnHeader>
                    {t("slack.listenColumn")}
                  </GridTableColumnHeader>
                  <GridTableColumnHeader>
                    {t("slack.reportColumn")}
                  </GridTableColumnHeader>
                  {accountKnown ? (
                    <GridTableColumnHeader>
                      {t("slack.agentAccount.column")}
                    </GridTableColumnHeader>
                  ) : null}
                  <GridTableColumnHeader>
                    {t("slack.useColumn")}
                  </GridTableColumnHeader>
                </GridTableHeader>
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
                  const name =
                    row.surface_kind === "dm"
                      ? t("slack.dm")
                      : archivedName
                        ? t("slack.archivedChannel", { name: archivedName })
                        : known
                          ? `#${known.name}`
                          : t("slack.channelId", {
                              id: row.external_surface_id ?? "",
                            });
                  const trouble = joinTroubleOf(row);
                  const paused = guestPausedAt(row);
                  const meta =
                    row.status === "gone" ? (
                      <Text as="span" variant="sub">
                        {t("slack.goneHint")}
                      </Text>
                    ) : row.status === "left" ? (
                      <span className="flex flex-wrap items-center gap-1">
                        <Text as="span" variant="sub">
                          {t("slack.leftHint")}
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
                        <Badge variant="gray">{t("slack.privateInvite")}</Badge>
                        <InviteCopy command={invite} notify={notify} />
                      </span>
                    ) : null;
                  return (
                    <GridTableRow key={row.id}>
                      <GridTableCell className="py-3">
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Text as="span" weight="medium">
                              <ChannelName>{name}</ChannelName>
                            </Text>
                            {row.surface_kind === "dm" ? null : (
                              <VisibilityBadge
                                isPrivate={
                                  row.surface_kind === "private_channel"
                                }
                              />
                            )}
                            {row.home ? (
                              <Badge variant="gray">{t("slack.home")}</Badge>
                            ) : null}
                            {row.emergency_stop ? (
                              <Badge variant="red">
                                {t("slack.emergencyStop.badge")}
                              </Badge>
                            ) : null}
                            {paused ? (
                              <Badge variant="amber">
                                {t("slack.agentAccount.paused")}
                              </Badge>
                            ) : null}
                            {row.status === "pending_approval" ? (
                              <Badge variant="amber">
                                {t("slack.pendingApproval")}
                              </Badge>
                            ) : row.status === "left" ? (
                              <Badge variant="red">{t("slack.left")}</Badge>
                            ) : row.status === "gone" ? (
                              <Badge variant="red">{t("slack.gone")}</Badge>
                            ) : null}
                          </div>
                          {meta}
                          {paused ? <GuestPauseLine at={paused} /> : null}
                        </div>
                      </GridTableCell>
                      <GridTableCell cardLabel={t("slack.listenColumn")}>
                        {manages &&
                        row.status !== "left" &&
                        row.status !== "gone" ? (
                          <span className={SELECT_CELL}>
                            <NativeSelect
                              size="sm"
                              // In a table the select's w-full squeezes it to one character.
                              className="w-auto max-w-full"
                              aria-label={t("slack.listenOf", {
                                channel: name,
                              })}
                              value={row.listen}
                              aria-disabled={update.isPending}
                              aria-invalid={refused(row, "listen")}
                              aria-describedby={
                                refused(row, "listen") ? refusalId : undefined
                              }
                              onChange={(event) =>
                                changeListen(
                                  row,
                                  name,
                                  event.target.value as Binding["listen"],
                                )
                              }
                            >
                              {BINDING_LISTEN.map((value) => (
                                <NativeSelectOption key={value} value={value}>
                                  {t(LISTEN_LABEL[value])}
                                </NativeSelectOption>
                              ))}
                            </NativeSelect>
                            {refused(row, "listen") ? (
                              <Badge variant="red">
                                {t("slack.listenRefused")}
                              </Badge>
                            ) : null}
                          </span>
                        ) : (
                          <Text as="span" variant="sub">
                            {t(LISTEN_LABEL[row.listen])}
                          </Text>
                        )}
                      </GridTableCell>
                      <GridTableCell cardLabel={t("slack.reportColumn")}>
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
                                refused(row, "report") ? refusalId : undefined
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
                                <NativeSelectOption key={value} value={value}>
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
                      </GridTableCell>
                      {accountKnown ? (
                        <GridTableCell
                          cardLabel={t("slack.agentAccount.column")}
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
                              refused(row, "account") ? refusalId : undefined
                            }
                            onChange={(on) => changeAccount(row, name, on)}
                          />
                        </GridTableCell>
                      ) : null}
                      <GridTableCell cardLabel={t("slack.useColumn")}>
                        {
                          // A left or gone binding takes no input and sends
                          // nothing, so a switch that reads "on" would be a lie.
                          row.status === "left" || row.status === "gone" ? (
                            <Text as="span" variant="sub">
                              {t("slack.inactive")}
                            </Text>
                          ) : manages ? (
                            // Stacked on a phone, so the column stays narrow
                            // enough to leave the channel's name room.
                            <div className="flex flex-col items-end gap-2 sm:flex-row sm:items-center">
                              {row.status === "pending_approval" &&
                              canApprove ? (
                                <RowAction
                                  aria-label={t("slack.approveChannel", {
                                    channel: name,
                                  })}
                                  disabled={approve.isPending}
                                  onClick={() => approve.mutate(row)}
                                >
                                  {t("slack.approve")}
                                </RowAction>
                              ) : null}
                              <Switch
                                aria-label={t("slack.inUseOf", {
                                  channel: name,
                                })}
                                checked={row.mode !== "off"}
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
                                    setStopTarget({ kind: "stop", row, name })
                                  }
                                >
                                  {t("slack.emergencyStop.action")}
                                </RowAction>
                              )}
                            </div>
                          ) : (
                            <Text as="span" variant="sub">
                              {t(row.mode !== "off" ? "slack.on" : "slack.off")}
                            </Text>
                          )
                        }
                      </GridTableCell>
                    </GridTableRow>
                  );
                })}
              </GridTable>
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

// The channel, its state and what to do about it; what it listens to; how it
// reports; then the in-use switch and any approve button beside it, as wide
// as the widest row's.
const COLUMNS = "minmax(0,1fr) max-content max-content max-content";
// The same with the agent's account before the in-use switch.
const ACCOUNT_COLUMNS =
  "minmax(0,1fr) max-content max-content max-content max-content";
const BINDING_LISTEN = Object.keys(LISTEN_LABEL) as Binding["listen"][];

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
