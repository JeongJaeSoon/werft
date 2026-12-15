import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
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
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { FormRow } from "../components/form-row.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { ExecutionNow } from "./execution-now.tsx";
import { useDeletedCount } from "./session-cleanups.tsx";
import { SECTIONS } from "./workspace-settings.tsx";

const PERMISSION = "installation.settings.manage";

type SwitchKey =
  | "checkpoint_gc_dry_run"
  | "reconciler_dry_run"
  | "slack_close_links";
type NumberKey = Exclude<
  InstallationConfigKey,
  | "workspace_enforce"
  | "session_archive_after_days"
  | "session_archive_dry_run"
  | "session_cleanup_after_days"
  | "turn_yield_enabled"
  | "packages_redirect_hosts"
  | SwitchKey
>;
type Enforce = InstallationConfig["workspace_enforce"]["value"];
type DaysEntry = InstallationConfig["session_archive_after_days"];
/** Only the keys to change. */
type Patch = {
  [K in InstallationConfigKey]?: InstallationConfig[K]["value"];
};
/** What is typed or chosen, by key; a key with none shows the saved value. */
type Drafts = Partial<
  Record<
    NumberKey | "session_archive_after_days" | "session_cleanup_after_days",
    string
  > &
    Record<SwitchKey, boolean> & {
      workspace_enforce: Enforce;
      session_archive_dry_run: boolean;
      turn_yield_enabled: boolean;
      packages_redirect_hosts: string;
    }
>;
/** One row of the form: a number limit's name, or one of the others. */
type Row =
  | NumberLimit["name"]
  | SwitchSetting["name"]
  | "yield"
  | "enforce"
  | "archive"
  | "cleanup"
  | "redirects";
/** A control that carries its own error: the archive row has two. */
type Field = Row | "archiveMode";

export type NumberLimit = {
  readonly key: NumberKey;
  /** Its messages, under `limits.<name>.`. */
  readonly name:
    | "wait"
    | "turn"
    | "stall"
    | "retries"
    | "idle"
    | "cost"
    | "tokens"
    | "share"
    | "hold"
    | "longTurn"
    | "storage"
    | "checkpoint"
    | "stopped"
    | "paused"
    | "gcAge";
  /** What migrate carried the value in from; none for a key born here. */
  readonly env: string | undefined;
  readonly min: number;
  /** True when min itself is refused. */
  readonly aboveMin: boolean;
  readonly max: number;
  readonly whole: boolean;
};

// The server's ranges; the web takes contracts as types only, so a test
// keeps these equal to the contract's.
export const NUMBER_LIMITS: readonly NumberLimit[] = [
  {
    key: "pending_request_ttl_sec",
    name: "wait",
    env: "PENDING_REQUEST_TTL_SEC",
    min: 1,
    aboveMin: false,
    max: 604_800,
    whole: true,
  },
  {
    key: "max_turn_seconds",
    name: "turn",
    env: "MAX_TURN_SECONDS",
    min: 1,
    aboveMin: false,
    max: 604_800,
    whole: true,
  },
  {
    key: "turn_stall_after_sec",
    name: "stall",
    env: undefined,
    min: 60,
    aboveMin: false,
    max: 604_800,
    whole: true,
  },
  {
    key: "provider_max_retries",
    name: "retries",
    env: "PROVIDER_MAX_RETRIES",
    min: 0,
    aboveMin: false,
    max: 10,
    whole: true,
  },
  {
    key: "worker_idle_sec",
    name: "idle",
    env: "WORKER_IDLE_TIMEOUT_SEC",
    min: 60,
    aboveMin: false,
    max: 7200,
    whole: true,
  },
  {
    key: "session_cost_limit_usd",
    name: "cost",
    env: "SESSION_COST_LIMIT_USD",
    min: 0,
    aboveMin: true,
    max: 1_000_000,
    whole: false,
  },
  {
    key: "session_token_limit",
    name: "tokens",
    env: "SESSION_TOKEN_LIMIT",
    min: 0,
    aboveMin: false,
    max: Number.MAX_SAFE_INTEGER,
    whole: true,
  },
  {
    key: "queue_owner_share_percent",
    name: "share",
    env: undefined,
    min: 1,
    aboveMin: false,
    max: 100,
    whole: true,
  },
  {
    key: "queue_slot_hold_sec",
    name: "hold",
    env: undefined,
    min: 0,
    aboveMin: false,
    max: 86_400,
    whole: true,
  },
  {
    key: "queue_long_turn_sec",
    name: "longTurn",
    env: undefined,
    min: 1,
    aboveMin: false,
    max: 604_800,
    whole: true,
  },
  {
    key: "storage_limit_bytes",
    name: "storage",
    env: "STORAGE_LIMIT_BYTES",
    min: 1,
    aboveMin: false,
    max: Number.MAX_SAFE_INTEGER,
    whole: true,
  },
  {
    key: "checkpoint_workspace_limit_bytes",
    name: "checkpoint",
    env: undefined,
    min: 268_435_456,
    aboveMin: false,
    max: 1_099_511_627_776,
    whole: true,
  },
  {
    key: "workspace_stopped_ttl_sec",
    name: "stopped",
    env: "EXECUTION_WORKSPACE_STOPPED_TTL_SEC",
    min: 0,
    aboveMin: false,
    max: 315_360_000,
    whole: true,
  },
  {
    key: "workspace_paused_ttl_sec",
    name: "paused",
    env: "EXECUTION_WORKSPACE_PAUSED_TTL_SEC",
    min: 0,
    aboveMin: false,
    max: 315_360_000,
    whole: true,
  },
  {
    key: "workspace_gc_min_age_sec",
    name: "gcAge",
    env: "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC",
    min: 0,
    aboveMin: false,
    max: 315_360_000,
    whole: true,
  },
];

export type SwitchSetting = {
  readonly key: SwitchKey;
  /** Its messages, under `limits.<name>.`. */
  readonly name: "checkpointDryRun" | "reconcilerDryRun" | "closeLinks";
  /** What migrate carried the value in from. */
  readonly env: string;
};

export const SWITCH_SETTINGS: readonly SwitchSetting[] = [
  {
    key: "checkpoint_gc_dry_run",
    name: "checkpointDryRun",
    env: "CHECKPOINT_GC_DRY_RUN",
  },
  {
    key: "reconciler_dry_run",
    name: "reconcilerDryRun",
    env: "RECONCILER_DRY_RUN",
  },
  {
    key: "slack_close_links",
    name: "closeLinks",
    env: "SLACK_ROLE_CLOSE_LINKS",
  },
];

export const ENFORCE_ENV = "WORKSPACE_ENFORCE";
export const ENFORCE_VALUES: readonly Enforce[] = ["warn", "fail", "off"];

/** 0 archives nothing; otherwise a whole number of days in this range. */
export const ARCHIVE_DAYS = {
  env: "SESSION_ARCHIVE_AFTER_DAYS",
  min: 30,
  max: 3650,
} as const;
export const ARCHIVE_DRY_RUN_ENV = "SESSION_ARCHIVE_DRY_RUN";

/** 0 cleans nothing up; otherwise a whole number of days in this range. */
export const CLEANUP_DAYS = { min: 30, max: 3650 } as const;

/** Whole days: 0, or in the range; else null. */
function daysOf(
  range: { readonly min: number; readonly max: number },
  text: string,
): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return days === 0 || (days >= range.min && days <= range.max) ? days : null;
}

export const archiveDaysOf = (text: string) => daysOf(ARCHIVE_DAYS, text);
export const cleanupDaysOf = (text: string) => daysOf(CLEANUP_DAYS, text);

export const REDIRECTS_ENV = "EGRESS_PACKAGES_REDIRECT_ALLOWLIST";
export const REDIRECT_HOSTS_MAX = 256;
const HOST_PORT =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):(\d{1,5})$/;

/** The hosts, one `host:port` a line (or comma), blanks dropped; else null. */
export function redirectHostsOf(text: string): string[] | null {
  const hosts = text.split(/[\s,]+/).filter((entry) => entry !== "");
  if (hosts.length > REDIRECT_HOSTS_MAX) return null;
  const valid = hosts.every((entry) => {
    const port = Number(HOST_PORT.exec(entry)?.[1] ?? 0);
    return port >= 1 && port <= 65_535;
  });
  return valid ? hosts : null;
}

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

/** Settings > Workspace > Execution settings: the installation admins'. */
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
      </div>
    </Page>
  );
}

const ROWS: readonly Row[] = [
  // The yield switch sits right below the turn time it goes by.
  ...NUMBER_LIMITS.flatMap((limit): Row[] =>
    limit.name === "longTurn" ? [limit.name, "yield"] : [limit.name],
  ),
  "enforce",
  "archive",
  ...SWITCH_SETTINGS.map((setting) => setting.name),
  "cleanup",
  "redirects",
];
const ROW_OF = Object.fromEntries([
  ...NUMBER_LIMITS.map((limit) => [limit.key, limit.name]),
  ...SWITCH_SETTINGS.map((setting) => [setting.key, setting.name]),
  ["turn_yield_enabled", "yield"],
  ["workspace_enforce", "enforce"],
  ["session_archive_after_days", "archive"],
  ["session_archive_dry_run", "archive"],
  ["session_cleanup_after_days", "cleanup"],
  ["packages_redirect_hosts", "redirects"],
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
      return t("limits.redirects.invalid", { max: REDIRECT_HOSTS_MAX });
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
            <NumberRow
              limit={limit}
              entry={config[limit.key]}
              typed={drafts[limit.key] ?? `${config[limit.key].value}`}
              error={errors[limit.name]}
              controlRef={controlOf(limit.name)}
              onChange={(text) => change({ [limit.key]: text } as Drafts)}
            />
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
                turns={config.conversation_turns_at_once ?? null}
                reportedAt={config.conversation_turns_reported_at ?? null}
              />
            ) : null}
          </Fragment>
        ))}
        <EnforceRow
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
            typed={
              drafts.packages_redirect_hosts ??
              config.packages_redirect_hosts.value.join("\n")
            }
            error={errors.redirects}
            controlRef={controlOf("redirects")}
            onChange={(text) => change({ packages_redirect_hosts: text })}
          />
        )}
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
  turns,
  reportedAt,
}: {
  /** Null while the runtime has not said, or the API is older than it. */
  readonly turns: number | null;
  /** When the runtime last said it; null when it never asked. */
  readonly reportedAt: string | null;
}) {
  const { t, locale } = useI18n();
  const id = useId();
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
                t("limits.conversationTurns.value", {
                  turns: new Intl.NumberFormat(locale).format(turns),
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
    </FormRow>
  );
}

/** A row's small print under its controls, read as one description. */
function Notes({
  id,
  lines,
}: {
  readonly id: string;
  readonly lines: readonly string[];
}) {
  return (
    <div id={id} className="flex min-w-0 flex-col gap-2">
      {lines.map((line) => (
        <Text key={line} variant="meta">
          {line}
        </Text>
      ))}
    </div>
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
          aria-invalid={error !== undefined || undefined}
          aria-describedby={describedBy(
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
        {cleanupDaysOf(typed) === entry.default ? null : (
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

/** Where a registry's redirect and a repository's LFS file are fetched from. */
function RedirectsRow({
  entry,
  typed,
  error,
  controlRef,
  onChange,
}: {
  readonly entry: InstallationConfig["packages_redirect_hosts"];
  readonly typed: string;
  readonly error: string | undefined;
  readonly controlRef: Ref<HTMLTextAreaElement>;
  readonly onChange: (text: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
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
            <Link
              to="/settings/workspace/session-cleanups"
              search={{ tab: "deleted" }}
            >
              {t("limits.cleanup.offLink")}
            </Link>
          </TextLink>
        </AlertDescription>
      ) : null}
    </Alert>
  );
}

function EnforceRow({
  entry,
  chosen,
  error,
  controlRef,
  onChange,
}: {
  readonly entry: InstallationConfig["workspace_enforce"];
  readonly chosen: Enforce;
  readonly error: string | undefined;
  readonly controlRef: Ref<HTMLSelectElement>;
  readonly onChange: (value: Enforce) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const label = (value: Enforce) => t(`limits.enforce.${value}`);

  return (
    <FormRow label={t("limits.enforce.title")} hint={t("limits.enforce.hint")}>
      {entry.blocked ? (
        <Blocked
          id={`${id}-blocked`}
          env={ENFORCE_ENV}
          refused={t("limits.enforce.refused")}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <NativeSelect
          ref={controlRef}
          name="workspace_enforce"
          value={chosen}
          aria-label={t("limits.enforce.label")}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={describedBy(
            entry.blocked && `${id}-blocked`,
            `${id}-notes`,
            error !== undefined && `${id}-error`,
          )}
          onChange={(event) => onChange(event.target.value as Enforce)}
        >
          {ENFORCE_VALUES.map((value) => (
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
          t("limits.enforce.options"),
          t(
            entry.saved || entry.blocked
              ? "limits.defaultIs"
              : "limits.defaultApplies",
            { value: label(entry.default) },
          ),
          t("limits.enforce.applies"),
        ]}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </FormRow>
  );
}
