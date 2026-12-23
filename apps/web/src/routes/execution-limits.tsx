import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  BudgetTimeZoneChange,
  InstallationConfig,
  InstallationConfigKey,
  UpdateInstallationConfigResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Button,
  ConfirmDialog,
  FieldError,
  FieldLabel,
  formatTimestamp,
  Input,
  NativeSelect,
  NativeSelectOption,
  Page,
  SettingsSection,
  Skeleton,
  Switch,
  Text,
  Textarea,
  Link as TextLink,
} from "@werft-ai/ui";
import {
  type FormEvent,
  Fragment,
  type Ref,
  useId,
  useRef,
  useState,
} from "react";
import { scopedKey } from "../api/queries.ts";
import {
  refusalText,
  useHasPermission,
  useRole,
  useWithheldReason,
} from "../auth/guard.tsx";
import { FormRow, Notes } from "../components/form-row.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { LockedNote } from "../components/locked-note.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  NUMBER_LIMITS,
  type NumberKey,
  type NumberLimit,
  SWITCH_SETTINGS,
  type SwitchKey,
  type SwitchSetting,
} from "./execution-limits-data.ts";
import {
  ARCHIVE_DAYS,
  ARCHIVE_DRY_RUN_ENV,
  archiveDaysOf,
  CLEANUP_DAYS,
  cleanupDaysOf,
  REDIRECT_HOSTS_MAX,
  REDIRECTS_ENV,
  redirectHostsOf,
} from "./execution-limits-values.ts";
import { ExecutionNow } from "./execution-now.tsx";
import { useDeletedCount } from "./session-cleanups.tsx";
import {
  ChannelKindRow,
  channelKindPending,
} from "./slack-channel-kind-check.tsx";
import { SECTIONS } from "./workspace-settings.tsx";

const PERMISSION = "installation.settings.manage";

type Enforce = InstallationConfig["workspace_enforce"]["value"];
type ContentMode = InstallationConfig["trace_content_mode"]["value"];
type DaysEntry = InstallationConfig["session_archive_after_days"];
/** Only the keys to change. */
type Patch = {
  [K in InstallationConfigKey]?: InstallationConfig[K]["value"];
};
/** What is typed or chosen, by key; a key with none shows the saved value. */
type Drafts = Partial<
  Record<
    | NumberKey
    | "session_archive_after_days"
    | "session_cleanup_after_days"
    | "slack_channel_kind_check_utc_minute"
    | "slack_channel_kind_check_interval_hours",
    string
  > &
    Record<SwitchKey, boolean> & {
      workspace_enforce: Enforce;
      trace_content_mode: ContentMode;
      session_archive_dry_run: boolean;
      turn_yield_enabled: boolean;
      packages_redirect_hosts: string;
      budget_time_zone: string;
    }
>;
/** One row of the form: a number limit's name, or one of the others. */
type Row =
  | NumberLimit["name"]
  | SwitchSetting["name"]
  | "yield"
  | "contentMode"
  | "enforce"
  | "archive"
  | "cleanup"
  | "redirects"
  | "budgetTimeZone"
  | "channelKind"
  | "channelKindHours";
/** A control that carries its own error: the archive row has two. */
type Field = Row | "archiveMode";

export const ENFORCE_ENV = "WORKSPACE_ENFORCE";
export const ENFORCE_VALUES: readonly Enforce[] = ["warn", "fail", "off"];
export const CONTENT_MODE_ENV = "TRACE_CONTENT_MODE";
export const CONTENT_MODE_VALUES: readonly ContentMode[] = ["full", "metadata"];

export * from "./execution-limits-values.ts";

/** The cleanup's period; an API older than the key answers without it. */
const cleanupOf = (config: InstallationConfig): DaysEntry | undefined =>
  "session_cleanup_after_days" in config
    ? config.session_cleanup_after_days
    : undefined;

const configKey = (client: ApiClient) =>
  scopedKey(client, "installation-config");

/** A plain decimal in the limit's range, else null. */
export function limitValueOf(limit: NumberLimit, text: string): number | null {
  const trimmed = text.trim();
  if (!(limit.whole ? /^\d+$/ : /^\d+(\.\d+)?$/).test(trimmed)) return null;
  const value = Number(trimmed);
  if (limit.whole && !Number.isSafeInteger(value)) return null;
  const aboveMin = limit.aboveMin ? value > limit.min : value >= limit.min;
  return aboveMin && value <= limit.max ? value : null;
}

/** Settings > System > Session rules: the installation admins'. */
export function ExecutionLimitsScreen() {
  const { t } = useI18n();
  const owns = useHasPermission(PERMISSION);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  if (!owns)
    return (
      <Page title={t("limits.title")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return (
    <Page title={t("limits.title")} description={t("limits.description")}>
      <div className={SECTIONS}>
        <OutcomeLine outcome={outcome} live />
        <ExecutionNow />
        <Limits onOutcome={setOutcome} />
        <SettingsSection
          title={t("runtimePackages.title")}
          description={t("runtimePackages.description")}
          actions={
            <Button asChild size="sm" variant="outline">
              <Link to="/settings/workspace/runtime/packages">
                {t("runtimePackages.open")}
              </Link>
            </Button>
          }
        />
      </div>
    </Page>
  );
}

const ROWS: readonly Row[] = [
  // The yield switch sits right below the turn time it goes by, and the
  // trace content mode right above the content size it goes with; the
  // budget time zone follows the spend limits.
  ...NUMBER_LIMITS.flatMap((limit): Row[] =>
    limit.name === "longTurn"
      ? [limit.name, "yield"]
      : limit.name === "contentBytes"
        ? ["contentMode", limit.name]
        : limit.name === "tokens"
          ? [limit.name, "budgetTimeZone"]
          : [limit.name],
  ),
  "enforce",
  "archive",
  ...SWITCH_SETTINGS.map((setting) => setting.name),
  "cleanup",
  "redirects",
  "channelKind",
  "channelKindHours",
];
const ROW_OF = Object.fromEntries([
  ...NUMBER_LIMITS.map((limit) => [limit.key, limit.name]),
  ...SWITCH_SETTINGS.map((setting) => [setting.key, setting.name]),
  ["turn_yield_enabled", "yield"],
  ["trace_content_mode", "contentMode"],
  ["workspace_enforce", "enforce"],
  ["session_archive_after_days", "archive"],
  ["session_archive_dry_run", "archive"],
  ["session_cleanup_after_days", "cleanup"],
  ["packages_redirect_hosts", "redirects"],
  ["budget_time_zone", "budgetTimeZone"],
  ["slack_channel_kind_check_utc_minute", "channelKind"],
  ["slack_channel_kind_check_interval_hours", "channelKindHours"],
]) as Record<string, Row | undefined>;

/** The rows of these keys, in the form's order. */
const rowsOf = (keys: readonly string[]): Row[] =>
  ROWS.filter((row) => keys.some((key) => ROW_OF[key] === row));

const FIELDS: readonly Field[] = [...ROWS, "archiveMode"];
const FIELD_OF: Record<string, Field | undefined> = {
  ...ROW_OF,
  session_archive_dry_run: "archiveMode",
};

/** The controls of these keys, in the form's order. */
const fieldsOf = (keys: readonly string[]): Field[] =>
  FIELDS.filter((field) => keys.some((key) => FIELD_OF[key] === field));

/**
 * What one save sends: each key whose shown value is not the saved one, or
 * that is blocked (it takes any valid value, the default shown included);
 * and the rows whose text cannot be sent.
 */
/**
 * The number limits this answer carries. During an upgrade the API that
 * answers may be the release before the one that served this page, and it
 * knows fewer keys: the rest of the screen still saves.
 */
const answeredOf = (config: InstallationConfig) =>
  NUMBER_LIMITS.filter((limit) => config[limit.key] !== undefined);
const switchesOf = (config: InstallationConfig) =>
  SWITCH_SETTINGS.filter((setting) => config[setting.key] !== undefined);

function pendingOf(
  config: InstallationConfig,
  drafts: Drafts,
): { readonly patch: Patch; readonly invalid: readonly Row[] } {
  const patch: Patch = {};
  const invalid: Row[] = [];
  const differs = (key: InstallationConfigKey, value: unknown) =>
    value !== config[key].value || config[key].blocked;
  for (const limit of answeredOf(config)) {
    const value = limitValueOf(
      limit,
      drafts[limit.key] ?? `${config[limit.key].value}`,
    );
    if (value === null) invalid.push(limit.name);
    else if (differs(limit.key, value)) patch[limit.key] = value;
  }
  // An older API answers without it, as with the number limits above.
  if (config.turn_yield_enabled !== undefined) {
    const yields = drafts.turn_yield_enabled ?? config.turn_yield_enabled.value;
    if (differs("turn_yield_enabled", yields)) {
      patch.turn_yield_enabled = yields;
    }
  }
  if (config.trace_content_mode !== undefined) {
    const mode = drafts.trace_content_mode ?? config.trace_content_mode.value;
    if (differs("trace_content_mode", mode)) patch.trace_content_mode = mode;
  }
  const enforce = drafts.workspace_enforce ?? config.workspace_enforce.value;
  if (differs("workspace_enforce", enforce)) patch.workspace_enforce = enforce;
  const days = archiveDaysOf(
    drafts.session_archive_after_days ??
      `${config.session_archive_after_days.value}`,
  );
  if (days === null) invalid.push("archive");
  else if (differs("session_archive_after_days", days)) {
    patch.session_archive_after_days = days;
  }
  const dryRun =
    drafts.session_archive_dry_run ?? config.session_archive_dry_run.value;
  if (differs("session_archive_dry_run", dryRun)) {
    patch.session_archive_dry_run = dryRun;
  }
  // An older API answers without them, as with the number limits above.
  for (const { key } of switchesOf(config)) {
    const on = drafts[key] ?? config[key].value;
    if (differs(key, on)) patch[key] = on;
  }
  const cleanup = cleanupOf(config);
  if (cleanup !== undefined) {
    const cleanupDays = cleanupDaysOf(
      drafts.session_cleanup_after_days ?? `${cleanup.value}`,
    );
    if (cleanupDays === null) invalid.push("cleanup");
    else if (cleanupDays !== cleanup.value || cleanup.blocked) {
      patch.session_cleanup_after_days = cleanupDays;
    }
  }
  // An older API answers without it, as with the number limits above.
  const redirects = config.packages_redirect_hosts;
  if (redirects !== undefined) {
    const hosts = redirectHostsOf(
      drafts.packages_redirect_hosts ?? redirects.value.join("\n"),
    );
    if (hosts === null) invalid.push("redirects");
    else if (
      hosts.join("\n") !== redirects.value.join("\n") ||
      redirects.blocked
    ) {
      patch.packages_redirect_hosts = hosts;
    }
  }
  // An older API answers without it, as with the number limits above.
  if (config.budget_time_zone !== undefined) {
    const zone = drafts.budget_time_zone ?? config.budget_time_zone.value;
    if (differs("budget_time_zone", zone)) patch.budget_time_zone = zone;
  }
  const kindCheck = channelKindPending(config, drafts);
  Object.assign(patch, kindCheck.patch);
  invalid.push(...kindCheck.invalid);
  return { patch, invalid };
}

/** The keys a refused body names; the server joins each issue's path. */
function refusedKeys(error: ApiError): string[] {
  const issues = (error.details as { issues?: unknown } | null)?.issues;
  if (!Array.isArray(issues)) return [];
  return issues.map(
    (issue) =>
      `${(issue as { path?: unknown }).path ?? ""}`.split(".")[0] ?? "",
  );
}

/** The package download hosts a refusal says a workspace also allows; null for any other refusal. */
function overlapOf(error: ApiError | undefined): string[] | null {
  const details = error?.details as {
    reason_code?: unknown;
    hosts?: unknown;
  } | null;
  if (details?.reason_code !== "allowed_address_overlap") return null;
  const { hosts } = details;
  return Array.isArray(hosts) ? hosts.map(String) : [];
}

/** All the limits in one form, saved with one request. */
function Limits({
  onOutcome,
}: {
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const read = useQuery({
    queryKey: configKey(client),
    queryFn: () =>
      unwrap(
        client.GET("/v1/installation-config"),
      ) as Promise<InstallationConfig>,
    retry: false,
  });
  // Untouched, a field follows the server's value as it refreshes.
  const [drafts, setDrafts] = useState<Drafts>({});
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [confirming, setConfirming] = useState(false);
  const controls = useRef<Partial<Record<Field, HTMLElement | null>>>({});

  const invalidText = (row: Field, error?: ApiError): string => {
    if (row === "archive" || row === "cleanup") {
      const [range, key] =
        row === "archive"
          ? [ARCHIVE_DAYS, "limits.archive.daysInvalid" as const]
          : [CLEANUP_DAYS, "limits.cleanup.daysInvalid" as const];
      return t(key, {
        min: range.min,
        max: new Intl.NumberFormat(locale).format(range.max),
      });
    }
    if (row === "redirects") {
      const overlap = overlapOf(error);
      return overlap === null
        ? t("limits.redirects.invalid", { max: REDIRECT_HOSTS_MAX })
        : t("networkAccess.redirectOverlap", { hosts: overlap.join(", ") });
    }
    if (row === "budgetTimeZone" && error?.code === "BAD_REQUEST") {
      return t("limits.budgetTimeZone.invalid");
    }
    if (row === "channelKind" || row === "channelKindHours") {
      return t(`limits.${row}.invalid`);
    }
    const limit = NUMBER_LIMITS.find((each) => each.name === row);
    // A choice or a switch is never invalid here; only the server refuses.
    if (limit === undefined) {
      return error ? refusalText(t, error, PERMISSION, role) : "";
    }
    return t(`limits.${limit.name}.invalid`, {
      max: new Intl.NumberFormat(locale).format(limit.max),
    });
  };
  const showErrors = (fields: readonly Field[], error?: ApiError) => {
    setErrors(
      Object.fromEntries(
        fields.map((field) => [field, invalidText(field, error)]),
      ),
    );
    const first = fields[0];
    if (first) controls.current[first]?.focus();
  };

  const save = useMutation<UpdateInstallationConfigResponse, ApiError, Patch>({
    mutationFn: (body) =>
      unwrap(client.PATCH("/v1/installation-config", { body })),
    onMutate: () => onOutcome(null),
    onSuccess: (answer, sent) => {
      const { receipt_id: _receipt, ...next } = answer;
      queryClient.setQueryData<InstallationConfig>(configKey(client), next);
      // Keep only what the saved config does not hold yet, such as a value
      // typed while the save was in flight.
      setDrafts((current) => {
        const left = pendingOf(next, current);
        return Object.fromEntries(
          Object.entries(current).filter(
            ([key]) =>
              key in left.patch ||
              left.invalid.some((row) => FIELD_OF[key] === row),
          ),
        ) as Drafts;
      });
      const rows = rowsOf(Object.keys(sent));
      const only = rows.length === 1 ? rows[0] : undefined;
      onOutcome({
        kind: "notice",
        text: only
          ? t(`limits.${only}.saved`)
          : t("limits.savedMany", { count: rows.length }),
      });
    },
    // One transaction: a refusal saved nothing, and every draft stays.
    onError: (error, sent) => {
      if (error.code !== "BAD_REQUEST") {
        onOutcome({
          kind: "error",
          text: refusalText(t, error, PERMISSION, role),
        });
        return;
      }
      const named = refusedKeys(error).filter((key) => key in sent);
      showErrors(fieldsOf(named.length > 0 ? named : Object.keys(sent)), error);
      onOutcome({ kind: "error", text: t("limits.notSaved") });
    },
  });

  if (read.isPending)
    return <Skeleton width="50%" label={t("status.loading.title")} />;
  if (read.isError) {
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  }
  const config = read.data;
  const { patch, invalid } = pendingOf(config, drafts);
  const count = new Set([...rowsOf(Object.keys(patch)), ...invalid]).size;
  const change = (next: Drafts) => {
    setDrafts((current) => ({ ...current, ...next }));
    const cleared = fieldsOf(Object.keys(next));
    setErrors((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([field]) => !cleared.includes(field as Field),
        ),
      ),
    );
  };
  const controlOf = (field: Field) => (element: HTMLElement | null) => {
    controls.current[field] = element;
  };

  const cleanup = cleanupOf(config);
  // Turning the cleanup on deletes sessions: said once, before the save.
  const turnsCleanupOn =
    cleanup?.value === 0 && (patch.session_cleanup_after_days ?? 0) > 0;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || count === 0) return;
    if (invalid.length > 0) {
      showErrors(invalid);
      return;
    }
    setErrors({});
    if (turnsCleanupOn) setConfirming(true);
    else save.mutate(patch);
  };

  return (
    <SettingsSection
      title={t("limits.section.title")}
      description={t("limits.section.description")}
      onSubmit={submit}
      foot={
        <>
          <Text as="span" variant="meta">
            {count === 0 ? t("limits.clean") : t("limits.pending", { count })}
          </Text>
          <Button
            type="submit"
            size="sm"
            aria-disabled={save.isPending || count === 0 || undefined}
          >
            {t("limits.save")}
          </Button>
        </>
      }
    >
      {/* One block: the form's gap-4 would otherwise add to each row's rule. */}
      <div>
        {answeredOf(config).map((limit) => (
          <Fragment key={limit.key}>
            {limit.name === "contentBytes" &&
            config.trace_content_mode !== undefined ? (
              <ChoiceRow
                configKey="trace_content_mode"
                name="contentMode"
                env={CONTENT_MODE_ENV}
                values={CONTENT_MODE_VALUES}
                label={(value) =>
                  value === "full"
                    ? t("limits.contentMode.full")
                    : t("limits.contentMode.metadata")
                }
                options={t("limits.contentMode.options")}
                entry={config.trace_content_mode}
                chosen={
                  drafts.trace_content_mode ?? config.trace_content_mode.value
                }
                error={errors.contentMode}
                controlRef={controlOf("contentMode")}
                onChange={(value) => change({ trace_content_mode: value })}
              />
            ) : null}
            <NumberRow
              limit={limit}
              entry={config[limit.key]}
              typed={drafts[limit.key] ?? `${config[limit.key].value}`}
              error={errors[limit.name]}
              controlRef={controlOf(limit.name)}
              onChange={(text) => change({ [limit.key]: text } as Drafts)}
            />
            {limit.name === "tokens" &&
            config.budget_time_zone !== undefined ? (
              <TimeZoneRow
                entry={config.budget_time_zone}
                change={config.budget_time_zone_change ?? null}
                chosen={
                  drafts.budget_time_zone ?? config.budget_time_zone.value
                }
                error={errors.budgetTimeZone}
                controlRef={controlOf("budgetTimeZone")}
                onChange={(zone) => change({ budget_time_zone: zone })}
              />
            ) : null}
            {limit.name === "longTurn" &&
            config.turn_yield_enabled !== undefined ? (
              <SwitchRow
                name="yield"
                env={undefined}
                entry={config.turn_yield_enabled}
                enabled={
                  drafts.turn_yield_enabled ?? config.turn_yield_enabled.value
                }
                error={errors.yield}
                controlRef={controlOf("yield")}
                onChange={(value) => change({ turn_yield_enabled: value })}
              />
            ) : null}
            {limit.name === "longTurn" ? (
              <TurnsRow
                runtimes={config.conversation_runtimes ?? 1}
                turns={config.conversation_turns_at_once ?? null}
                reportedAt={config.conversation_turns_reported_at ?? null}
              />
            ) : null}
          </Fragment>
        ))}
        <ChoiceRow
          configKey="workspace_enforce"
          name="enforce"
          env={ENFORCE_ENV}
          values={ENFORCE_VALUES}
          label={(value) => t(`limits.enforce.${value}`)}
          options={t("limits.enforce.options")}
          entry={config.workspace_enforce}
          chosen={drafts.workspace_enforce ?? config.workspace_enforce.value}
          error={errors.enforce}
          controlRef={controlOf("enforce")}
          onChange={(value) => change({ workspace_enforce: value })}
        />
        <ArchiveRow
          config={config}
          typed={
            drafts.session_archive_after_days ??
            `${config.session_archive_after_days.value}`
          }
          dryRun={
            drafts.session_archive_dry_run ??
            config.session_archive_dry_run.value
          }
          daysError={errors.archive}
          modeError={errors.archiveMode}
          daysRef={controlOf("archive")}
          modeRef={controlOf("archiveMode")}
          onChange={change}
        />
        {switchesOf(config).map(({ key, name, env }) => (
          <SwitchRow
            key={key}
            name={name}
            env={env}
            entry={config[key]}
            enabled={drafts[key] ?? config[key].value}
            error={errors[name]}
            controlRef={controlOf(name)}
            onChange={(value) => change({ [key]: value })}
          />
        ))}
        {cleanup === undefined ? null : (
          <CleanupRow
            entry={cleanup}
            typed={drafts.session_cleanup_after_days ?? `${cleanup.value}`}
            error={errors.cleanup}
            controlRef={controlOf("cleanup")}
            onChange={(text) => change({ session_cleanup_after_days: text })}
          />
        )}
        {config.packages_redirect_hosts === undefined ? null : (
          <RedirectsRow
            entry={config.packages_redirect_hosts}
            overlaps={config.packages_redirect_overlaps ?? []}
            refusals={config.allowed_address_refusals}
            typed={
              drafts.packages_redirect_hosts ??
              config.packages_redirect_hosts.value.join("\n")
            }
            error={errors.redirects}
            controlRef={controlOf("redirects")}
            onChange={(text) => change({ packages_redirect_hosts: text })}
          />
        )}
        <ChannelKindRow
          config={config}
          typed={drafts}
          timeError={errors.channelKind}
          hoursError={errors.channelKindHours}
          timeRef={controlOf("channelKind")}
          hoursRef={controlOf("channelKindHours")}
          onChange={change}
        />
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!save.isPending) setConfirming(open);
        }}
        title={t("limits.cleanup.confirmTitle")}
        consequence={
          <span className="flex flex-col gap-2">
            {[
              t("limits.cleanup.confirmDelete", {
                days: new Intl.NumberFormat(locale).format(
                  patch.session_cleanup_after_days ?? 0,
                ),
              }),
              t("limits.cleanup.confirmRestore"),
              t("limits.cleanup.confirmKeep"),
              t("limits.cleanup.confirmSpared"),
            ].map((line) => (
              <span key={line}>{line}</span>
            ))}
          </span>
        }
        confirmLabel={t("limits.cleanup.confirm")}
        cancelLabel={t("common.cancel")}
        busy={save.isPending}
        onConfirm={() =>
          save.mutate(patch, { onSettled: () => setConfirming(false) })
        }
      />
    </SettingsSection>
  );
}

/** The ids, space-separated, or none. */
const describedBy = (...ids: readonly (string | false)[]) =>
  ids.filter((id) => id !== false).join(" ") || undefined;

function Blocked({
  id,
  env,
  refused,
}: {
  readonly id: string;
  readonly env: string | undefined;
  readonly refused: string;
}) {
  const { t } = useI18n();
  return (
    <Alert variant="amber" role="status">
      <AlertDescription id={id}>
        {env === undefined
          ? t("limits.blockedSaved", { refused })
          : t("limits.blocked", { env, refused })}
      </AlertDescription>
    </Alert>
  );
}

function NumberRow({
  limit,
  entry,
  typed,
  error,
  controlRef,
  onChange,
}: {
  readonly limit: NumberLimit;
  readonly entry: InstallationConfig[NumberKey];
  readonly typed: string;
  readonly error: string | undefined;
  readonly controlRef: Ref<HTMLInputElement>;
  readonly onChange: (text: string) => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const { name } = limit;
  const valueText = (value: number) =>
    name === "tokens" && value === 0
      ? t("limits.tokens.none")
      : t(`limits.${name}.value`, {
          value: new Intl.NumberFormat(locale, {
            maximumFractionDigits: 20,
          }).format(value),
        });

  return (
    <FormRow label={t(`limits.${name}.title`)} hint={t(`limits.${name}.hint`)}>
      {entry.blocked ? (
        <Blocked
          id={`${id}-blocked`}
          env={limit.env}
          refused={t(`limits.${name}.refused`)}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <Input
          ref={controlRef}
          className="max-w-50"
          name={limit.key}
          type="number"
          inputMode={limit.whole ? "numeric" : "decimal"}
          min={limit.min}
          max={limit.max}
          step={limit.whole ? 1 : "any"}
          value={typed}
          aria-label={t(`limits.${name}.label`)}
          aria-invalid={error !== undefined || undefined}
          // Heard on reaching the field, not only when the page loads.
          aria-describedby={describedBy(
            entry.blocked && `${id}-blocked`,
            `${id}-notes`,
            error !== undefined && `${id}-error`,
          )}
          onChange={(event) => onChange(event.target.value)}
        />
        {/* The label already says the unit; this is for sighted readers. */}
        <Text as="span" variant="sub" aria-hidden="true">
          {t(`limits.${name}.unit`)}
        </Text>
        {limitValueOf(limit, typed) === entry.default ? null : (
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange(`${entry.default}`)}
          >
            {t("limits.useDefault")}
          </Button>
        )}
      </div>
      <Notes
        id={`${id}-notes`}
        lines={[
          t(`limits.${name}.detail`),
          t(
            entry.saved || entry.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: valueText(entry.default) },
          ),
          t(`limits.${name}.applies`),
        ]}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </FormRow>
  );
}

/** One on/off setting: the turn yield, or one of SWITCH_SETTINGS. */
function SwitchRow({
  name,
  env,
  entry,
  enabled,
  error,
  controlRef,
  onChange,
}: {
  readonly name: "yield" | SwitchSetting["name"];
  readonly env: string | undefined;
  readonly entry: InstallationConfig["turn_yield_enabled"];
  readonly enabled: boolean;
  readonly error: string | undefined;
  readonly controlRef: Ref<HTMLButtonElement>;
  readonly onChange: (value: boolean) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const stateText = (on: boolean) =>
    t(on ? "limits.switch.on" : "limits.switch.off");

  return (
    <FormRow label={t(`limits.${name}.title`)} hint={t(`limits.${name}.hint`)}>
      {entry.blocked ? (
        <Blocked
          id={`${id}-blocked`}
          env={env}
          refused={t(`limits.${name}.refused`)}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <Switch
          ref={controlRef}
          checked={enabled}
          aria-label={t(`limits.${name}.label`)}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={describedBy(
            entry.blocked && `${id}-blocked`,
            `${id}-notes`,
            error !== undefined && `${id}-error`,
          )}
          onCheckedChange={onChange}
        />
        {/* The switch already says its state; this is for sighted readers. */}
        <Text as="span" variant="sub" aria-hidden="true">
          {stateText(enabled)}
        </Text>
      </div>
      <Notes
        id={`${id}-notes`}
        lines={[
          t(`limits.${name}.detail`),
          t(
            entry.saved || entry.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: stateText(entry.default) },
          ),
          t(`limits.${name}.applies`),
        ]}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </FormRow>
  );
}

/** How many turns the conversation runtime runs at once; nothing to change. */
function TurnsRow({
  runtimes,
  turns,
  reportedAt,
}: {
  /** How many runtimes are there; one when the API is older than the field. */
  readonly runtimes: number;
  /** Null while no runtime has said, or the API is older than it. */
  readonly turns: number | null;
  /** When a runtime last asked; null when none is there. */
  readonly reportedAt: string | null;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const number = new Intl.NumberFormat(locale);
  return (
    <FormRow
      label={t("limits.conversationTurns.title")}
      hint={t("limits.conversationTurns.hint")}
    >
      <Notes
        id={`${id}-notes`}
        lines={
          turns === null
            ? [t("limits.conversationTurns.unknown")]
            : [
                runtimes > 1
                  ? t("limits.conversationTurns.valueOfRuntimes", {
                      runtimes: number.format(runtimes),
                      turns: number.format(turns),
                    })
                  : t("limits.conversationTurns.value", {
                      turns: number.format(turns),
                    }),
                ...(reportedAt === null
                  ? []
                  : [
                      t("limits.conversationTurns.reportedAt", {
                        at: formatTimestamp(reportedAt, locale),
                      }),
                    ]),
              ]
        }
      />
      <Text variant="meta">
        <TextLink asChild underline="always">
          <Link to="/settings/workspace/conversation-runtimes">
            {t("conversationRuntimes.title")}
          </Link>
        </TextLink>
      </Text>
    </FormRow>
  );
}

/** The runtime's IANA zones, UTC first, and the saved one if it lacks it. */
function zoneChoices(saved: string): string[] {
  const zones = new Set(["UTC", saved]);
  for (const zone of Intl.supportedValuesOf("timeZone")) zones.add(zone);
  return [...zones];
}

/** The zone budget months are cut in, and when a saved change takes over. */
function TimeZoneRow({
  entry,
  change,
  chosen,
  error,
  controlRef,
  onChange,
}: {
  readonly entry: InstallationConfig["budget_time_zone"];
  readonly change: BudgetTimeZoneChange | null;
  readonly chosen: string;
  readonly error: string | undefined;
  readonly controlRef: Ref<HTMLSelectElement>;
  readonly onChange: (zone: string) => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();

  return (
    <FormRow
      label={t("limits.budgetTimeZone.title")}
      hint={t("limits.budgetTimeZone.hint")}
    >
      {entry.blocked ? (
        <Blocked
          id={`${id}-blocked`}
          env={undefined}
          refused={t("limits.budgetTimeZone.refused")}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <NativeSelect
          ref={controlRef}
          name="budget_time_zone"
          value={chosen}
          aria-label={t("limits.budgetTimeZone.label")}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={describedBy(
            entry.blocked && `${id}-blocked`,
            `${id}-notes`,
            error !== undefined && `${id}-error`,
          )}
          onChange={(event) => onChange(event.target.value)}
        >
          {zoneChoices(entry.value).map((zone) => (
            <NativeSelectOption key={zone} value={zone}>
              {zone}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {chosen === entry.default ? null : (
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange(entry.default)}
          >
            {t("limits.useDefault")}
          </Button>
        )}
      </div>
      <Notes
        id={`${id}-notes`}
        lines={[
          t("limits.budgetTimeZone.detail"),
          t(
            entry.saved || entry.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: entry.default },
          ),
          t("limits.budgetTimeZone.applies"),
          ...(change === null
            ? []
            : [
                t("limits.budgetTimeZone.pending", {
                  zone: entry.value,
                  date: formatTimestamp(change.applies_from, locale),
                  previous: change.previous,
                }),
              ]),
        ]}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </FormRow>
  );
}

/** The archive's days and what it does, in one row. */
function ArchiveRow({
  config,
  typed,
  dryRun,
  daysError,
  modeError,
  daysRef,
  modeRef,
  onChange,
}: {
  readonly config: InstallationConfig;
  readonly typed: string;
  readonly dryRun: boolean;
  readonly daysError: string | undefined;
  readonly modeError: string | undefined;
  readonly daysRef: Ref<HTMLInputElement>;
  readonly modeRef: Ref<HTMLSelectElement>;
  readonly onChange: (next: Drafts) => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const days = config.session_archive_after_days;
  const mode = config.session_archive_dry_run;
  const status = config.session_archive;
  const daysText = (value: number) =>
    value === 0
      ? t("limits.archive.off")
      : t("limits.archive.daysValue", {
          value: new Intl.NumberFormat(locale).format(value),
        });
  const modeText = (chosen: boolean) =>
    t(chosen ? "limits.archive.count" : "limits.archive.move");
  const notice = !status.available && `${id}-notice`;
  const isDefault =
    archiveDaysOf(typed) === days.default && dryRun === mode.default;

  return (
    <FormRow label={t("limits.archive.title")} hint={t("limits.archive.hint")}>
      {status.available ? null : (
        <Alert variant="amber" role="status">
          <AlertDescription id={`${id}-notice`}>
            {t(`limits.archive.unavailable.${status.reason ?? "unversioned"}`)}
          </AlertDescription>
        </Alert>
      )}
      {days.blocked ? (
        <Blocked
          id={`${id}-days-blocked`}
          env={ARCHIVE_DAYS.env}
          refused={t("limits.archive.refused")}
        />
      ) : null}
      {mode.blocked ? (
        <Blocked
          id={`${id}-mode-blocked`}
          env={ARCHIVE_DRY_RUN_ENV}
          refused={t("limits.archive.refused")}
        />
      ) : null}
      <FieldLabel htmlFor={`${id}-days`} className="font-normal">
        {t("limits.archive.daysLabel")}
      </FieldLabel>
      <div className="flex items-center gap-2">
        <Input
          ref={daysRef}
          id={`${id}-days`}
          className="max-w-50"
          name="session_archive_after_days"
          type="number"
          inputMode="numeric"
          min={0}
          max={ARCHIVE_DAYS.max}
          step={1}
          value={typed}
          aria-invalid={daysError !== undefined || undefined}
          aria-describedby={describedBy(
            notice,
            days.blocked && `${id}-days-blocked`,
            `${id}-days-notes`,
            daysError !== undefined && `${id}-days-error`,
          )}
          onChange={(event) =>
            onChange({ session_archive_after_days: event.target.value })
          }
        />
        {/* The label already says the unit; this is for sighted readers. */}
        <Text as="span" variant="sub" aria-hidden="true">
          {t("limits.archive.daysUnit")}
        </Text>
      </div>
      <Notes
        id={`${id}-days-notes`}
        lines={[
          t(
            days.saved || days.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: daysText(days.default) },
          ),
        ]}
      />
      <FieldError id={`${id}-days-error`}>{daysError}</FieldError>
      <FieldLabel htmlFor={`${id}-mode`} className="font-normal">
        {t("limits.archive.modeLabel")}
      </FieldLabel>
      <div className="flex items-center gap-2">
        <NativeSelect
          ref={modeRef}
          id={`${id}-mode`}
          name="session_archive_dry_run"
          value={dryRun ? "count" : "move"}
          aria-invalid={modeError !== undefined || undefined}
          aria-describedby={describedBy(
            notice,
            mode.blocked && `${id}-mode-blocked`,
            `${id}-mode-notes`,
            modeError !== undefined && `${id}-mode-error`,
          )}
          onChange={(event) =>
            onChange({
              session_archive_dry_run: event.target.value === "count",
            })
          }
        >
          <NativeSelectOption value="count">
            {modeText(true)}
          </NativeSelectOption>
          <NativeSelectOption value="move">
            {modeText(false)}
          </NativeSelectOption>
        </NativeSelect>
        {isDefault ? null : (
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              onChange({
                session_archive_after_days: `${days.default}`,
                session_archive_dry_run: mode.default,
              })
            }
          >
            {t("limits.useDefault")}
          </Button>
        )}
      </div>
      <Notes
        id={`${id}-mode-notes`}
        lines={[
          t("limits.archive.options"),
          t(
            mode.saved || mode.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: modeText(mode.default) },
          ),
          t("limits.archive.detail"),
          t("limits.archive.applies"),
        ]}
      />
      <FieldError id={`${id}-mode-error`}>{modeError}</FieldError>
    </FormRow>
  );
}

/** The cleanup of unused sessions: its period, 0 for off. */
function CleanupRow({
  entry,
  typed,
  error,
  controlRef,
  onChange,
}: {
  readonly entry: DaysEntry;
  readonly typed: string;
  readonly error: string | undefined;
  readonly controlRef: Ref<HTMLInputElement>;
  readonly onChange: (text: string) => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const withheld = useWithheldReason("session_cleanup.manage");
  const daysText = (value: number) =>
    value === 0
      ? t("limits.cleanup.off")
      : t("limits.cleanup.daysValue", {
          value: new Intl.NumberFormat(locale).format(value),
        });
  const turningOff = entry.value > 0 && cleanupDaysOf(typed) === 0;

  return (
    <FormRow label={t("limits.cleanup.title")} hint={t("limits.cleanup.hint")}>
      {entry.blocked ? (
        <Blocked
          id={`${id}-blocked`}
          env={undefined}
          refused={t("limits.cleanup.refused")}
        />
      ) : null}
      {turningOff ? <CleanupOffNotice id={`${id}-off`} /> : null}
      <FieldLabel htmlFor={`${id}-days`} className="font-normal">
        {t("limits.cleanup.daysLabel")}
      </FieldLabel>
      <div className="flex items-center gap-2">
        <Input
          ref={controlRef}
          id={`${id}-days`}
          className="max-w-50"
          name="session_cleanup_after_days"
          type="number"
          inputMode="numeric"
          min={0}
          max={CLEANUP_DAYS.max}
          step={1}
          value={typed}
          disabled={withheld !== undefined}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={describedBy(
            withheld !== undefined && `${id}-withheld`,
            entry.blocked && `${id}-blocked`,
            turningOff && `${id}-off`,
            `${id}-notes`,
            error !== undefined && `${id}-error`,
          )}
          onChange={(event) => onChange(event.target.value)}
        />
        {/* The label already says the unit; this is for sighted readers. */}
        <Text as="span" variant="sub" aria-hidden="true">
          {t("limits.cleanup.daysUnit")}
        </Text>
        {withheld !== undefined ||
        cleanupDaysOf(typed) === entry.default ? null : (
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange(`${entry.default}`)}
          >
            {t("limits.useDefault")}
          </Button>
        )}
      </div>
      <LockedNote id={`${id}-withheld`} reason={withheld} />
      <Notes
        id={`${id}-notes`}
        lines={[
          t("limits.cleanup.detail"),
          t(
            entry.saved || entry.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: daysText(entry.default) },
          ),
          t("limits.cleanup.applies"),
        ]}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </FormRow>
  );
}

const SAVED_REFUSALS = {
  credential_route_host: "networkAccess.savedRefusal.credential_route_host",
  packages_redirect_host: "networkAccess.savedRefusal.packages_redirect_host",
  resolves_to_private: "networkAccess.savedRefusal.resolves_to_private",
} as const;

/** Where a registry's redirect and a repository's LFS file are fetched from. */
function RedirectsRow({
  entry,
  overlaps,
  refusals,
  typed,
  error,
  controlRef,
  onChange,
}: {
  readonly entry: InstallationConfig["packages_redirect_hosts"];
  /** Saved hosts some workspace also allows directly; kept from before saving refused them. */
  readonly overlaps: readonly string[];
  /** Saved allowed addresses the console would refuse now; an older API sends none, and `overlaps` stands in. */
  readonly refusals: InstallationConfig["allowed_address_refusals"];
  readonly typed: string;
  readonly error: string | undefined;
  readonly controlRef: Ref<HTMLTextAreaElement>;
  readonly onChange: (text: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const warning =
    refusals === undefined
      ? overlaps.length > 0
        ? t("networkAccess.redirectOverlapping", { hosts: overlaps.join(", ") })
        : null
      : refusals.length > 0
        ? t("networkAccess.savedRefusals", {
            hosts: refusals
              .map(({ host, reason }) =>
                // A newer API can name a reason this web does not know.
                Object.hasOwn(SAVED_REFUSALS, reason)
                  ? `${host} (${t(SAVED_REFUSALS[reason])})`
                  : `${host} (${reason})`,
              )
              .join(", "),
          })
        : null;
  return (
    <FormRow
      label={t("limits.redirects.title")}
      hint={t("limits.redirects.hint")}
    >
      {entry.blocked ? (
        <Blocked
          id={`${id}-blocked`}
          env={REDIRECTS_ENV}
          refused={t("limits.redirects.refused")}
        />
      ) : null}
      {warning === null ? null : (
        <Alert variant="amber" role="status">
          <AlertDescription id={`${id}-overlaps`}>{warning}</AlertDescription>
        </Alert>
      )}
      <Textarea
        ref={controlRef}
        name="packages_redirect_hosts"
        rows={3}
        spellCheck={false}
        autoCapitalize="off"
        value={typed}
        aria-label={t("limits.redirects.label")}
        aria-invalid={error !== undefined || undefined}
        aria-describedby={describedBy(
          entry.blocked && `${id}-blocked`,
          warning !== null && `${id}-overlaps`,
          `${id}-notes`,
          error !== undefined && `${id}-error`,
        )}
        onChange={(event) => onChange(event.target.value)}
      />
      <Notes
        id={`${id}-notes`}
        lines={[
          t("limits.redirects.detail"),
          t(
            entry.saved || entry.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: t("limits.redirects.none") },
          ),
          t("limits.redirects.applies"),
        ]}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </FormRow>
  );
}

/**
 * Turning the cleanup off stops its notices and deletions, not the purge of
 * what it already deleted: said while 0 is typed over a period.
 */
function CleanupOffNotice({ id }: { readonly id: string }) {
  const { t, locale } = useI18n();
  const lists = useHasPermission("session.admin_list");
  const count = useDeletedCount();
  if (count === 0) return null;
  return (
    <Alert variant="amber" role="status">
      <AlertDescription id={id}>
        {count === undefined
          ? t("limits.cleanup.offPlain")
          : t("limits.cleanup.offCount", {
              count: new Intl.NumberFormat(locale).format(count),
            })}
      </AlertDescription>
      {lists ? (
        <AlertDescription>
          <TextLink asChild underline="always">
            <Link to="/sessions/cleanups" search={{ tab: "deleted" }}>
              {t("limits.cleanup.offLink")}
            </Link>
          </TextLink>
        </AlertDescription>
      ) : null}
    </Alert>
  );
}

/** One setting chosen from a few values: workspace size or trace content. */
function ChoiceRow<V extends Enforce | ContentMode>({
  configKey,
  name,
  env,
  values,
  label,
  options,
  entry,
  chosen,
  error,
  controlRef,
  onChange,
}: {
  readonly configKey: "workspace_enforce" | "trace_content_mode";
  readonly name: "enforce" | "contentMode";
  readonly env: string;
  readonly values: readonly V[];
  readonly label: (value: V) => string;
  /** What each value does. */
  readonly options: string;
  readonly entry: {
    readonly default: V;
    readonly saved: boolean;
    readonly blocked: boolean;
  };
  readonly chosen: V;
  readonly error: string | undefined;
  readonly controlRef: Ref<HTMLSelectElement>;
  readonly onChange: (value: V) => void;
}) {
  const { t } = useI18n();
  const id = useId();

  return (
    <FormRow label={t(`limits.${name}.title`)} hint={t(`limits.${name}.hint`)}>
      {entry.blocked ? (
        <Blocked
          id={`${id}-blocked`}
          env={env}
          refused={t(`limits.${name}.refused`)}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <NativeSelect
          ref={controlRef}
          name={configKey}
          value={chosen}
          aria-label={t(`limits.${name}.label`)}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={describedBy(
            entry.blocked && `${id}-blocked`,
            `${id}-notes`,
            error !== undefined && `${id}-error`,
          )}
          onChange={(event) => onChange(event.target.value as V)}
        >
          {values.map((value) => (
            <NativeSelectOption key={value} value={value}>
              {label(value)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {chosen === entry.default ? null : (
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange(entry.default)}
          >
            {t("limits.useDefault")}
          </Button>
        )}
      </div>
      <Notes
        id={`${id}-notes`}
        lines={[
          options,
          t(
            entry.saved || entry.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: label(entry.default) },
          ),
          t(`limits.${name}.applies`),
        ]}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </FormRow>
  );
}
