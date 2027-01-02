import {
  type UseMutationResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  InstallationConfig,
  UnusedSessions,
  UpdateInstallationConfigResponse,
} from "@werft-ai/contracts";
import {
  type NumberValue,
  REMOVED_ENV_OF,
  useWerft,
  VALUES,
} from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConfirmDialog,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  formatTimestamp,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
  RowAction,
  RowListItem,
  SettingRow,
  Skeleton,
  Switch,
  Link as TextLink,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import {
  refusalText,
  useHasPermission,
  useRole,
  useWithheldReason,
} from "../auth/guard.tsx";
import { useReveal } from "../components/advanced.tsx";
import { settingsChanged } from "../components/agent-settings-conflict.tsx";
import { Notes } from "../components/form-row.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { SettingField } from "../components/setting-field.tsx";
import {
  SavedNow,
  SettingsConflict,
} from "../components/settings-conflict.tsx";
import { useNotify } from "../components/toast.tsx";
import { isMessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import {
  AuditExportLine,
  auditExportWarns,
  installationConfigQuery,
} from "./audit-export-status.tsx";
import {
  type Draft,
  draftOf,
  inUnits,
  type LimitId,
  savedValue,
} from "./execution-limits-data.ts";
import { FormDialog } from "./settings-entries.tsx";

export const LIMITS_PERMISSION = "installation.settings.manage";

type Save = UseMutationResult<
  UpdateInstallationConfigResponse,
  ApiError,
  {
    readonly value: unknown;
    /** What several values were changed from; a single one needs none. */
    readonly seen?: unknown;
  }
>;

const nameOf = (t: Translate, id: LimitId) => t(`setting.${id}.name`);

/** The line on the row: the window's, unless that one is too long for it. */
const lineOf = (t: Translate, id: LimitId) => {
  const row = `setting.${id}.row`;
  return t(isMessageKey(row) ? row : `setting.${id}.hint`);
};

/** A number in the largest unit it is a whole number of. */
export function useNumberText() {
  const { t, locale } = useI18n();
  return (rule: NumberValue, value: number): string => {
    const { count, unit } = inUnits(rule, value);
    const number = { maximumFractionDigits: 20 };
    if (unit === "usd")
      return new Intl.NumberFormat(locale, {
        ...number,
        style: "currency",
        currency: "USD",
        currencyDisplay: "narrowSymbol",
      }).format(count);
    const text = new Intl.NumberFormat(locale, number).format(count);
    if (unit === "ratio") return text;
    return unit === "day" && count === 1
      ? t("limits.unit.oneDay", { value: text })
      : t(`limits.unit.${unit}`, { value: text });
  };
}

const zeroText = (t: Translate, id: LimitId) =>
  t(`setting.${id as "session_token_limit"}.zero`);

const optionText = (t: Translate, id: LimitId, value: string) =>
  t(`setting.${id as "workspace_enforce"}.option.${value as "warn"}` as const);

/** A value as the row and the dialog's notes read it out. */
export function useValueText() {
  const { t } = useI18n();
  const numberText = useNumberText();
  return (id: LimitId, value: unknown): string => {
    const rule = VALUES[id];
    switch (rule.kind) {
      case "number":
        return "zero" in rule && value === 0
          ? zeroText(t, id)
          : numberText(rule, value as number);
      case "switch":
        return t(value ? "limits.switch.on" : "limits.switch.off");
      case "choice":
        return optionText(t, id, value as string);
      case "group": {
        const { mode, after_days: days } = value as {
          readonly mode: string;
          readonly after_days?: number;
        };
        return [
          ...(days === undefined
            ? []
            : [numberText(rule.fields.after_days, days)]),
          optionText(t, id, mode),
        ].join(" · ");
      }
      case "lines": {
        const count = (value as string[]).length;
        return count === 0
          ? t("limits.none")
          : t("limits.unit.hosts", { value: `${count}` });
      }
      case "zone":
        return value as string;
    }
  };
}

/** Saves one setting, and shows what the server then holds for all of them. */
function useSaveLimit(id: LimitId): Save {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: ({ value, seen }) =>
      unwrap(
        client.PATCH("/v1/installation-config", {
          body: {
            [id]: value,
            ...(id === "packages_redirect_hosts" || id === "session_archiving"
              ? { [`expected_${id}`]: seen }
              : {}),
          },
        }),
      ),
    onSuccess: ({ receipt_id: _receipt, ...next }) => {
      cache.setQueryData<InstallationConfig>(
        installationConfigQuery(client).queryKey,
        next,
      );
      notify(t("limits.saved", { name: nameOf(t, id) }));
    },
  });
}

/**
 * Settings of the whole installation on a page of the workspace's: no row for
 * one who may not change them.
 */
export function InstallationRows({
  ids,
}: {
  readonly ids: readonly LimitId[];
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const may = useHasPermission(LIMITS_PERMISSION);
  const read = useQuery({ ...installationConfigQuery(client), enabled: may });
  if (!may) return null;
  if (read.data) return <LimitRows ids={ids} config={read.data} />;
  return (
    <RowListItem>
      {read.isError ? (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      ) : (
        <Skeleton width="50%" label={t("status.loading.title")} />
      )}
    </RowListItem>
  );
}

/** The rows an API older than this page may answer without stay off it. */
export const answered = (config: InstallationConfig, ids: readonly LimitId[]) =>
  ids.filter((id) => config[id] !== undefined);

export function LimitRows({
  ids,
  config,
}: {
  readonly ids: readonly LimitId[];
  readonly config: InstallationConfig;
}) {
  return answered(config, ids).map((id) => (
    <LimitRow key={id} id={id} config={config} />
  ));
}

/** One setting of the installation, on whichever page it stands. */
export function LimitRow({
  id,
  config,
}: {
  readonly id: LimitId;
  readonly config: InstallationConfig;
}) {
  const { t, locale } = useI18n();
  const role = useRole();
  const valueText = useValueText();
  const withheld = useWithheldReason(
    id === "session_cleanup_after_days"
      ? "session_cleanup.manage"
      : LIMITS_PERMISSION,
  );
  const save = useSaveLimit(id);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const { value, blocked } = config[id];
  const title = nameOf(t, id);
  const zone = id === "budget_time_zone" && config.budget_time_zone_change;
  // A switch with no usable value has no side to show: it is chosen instead.
  const flips = VALUES[id].kind === "switch" && !blocked;
  const exporting =
    id === "audit_export_enabled" ? config.audit_export : undefined;
  // The server refuses it on; one left on can still be turned off.
  const cannotTurnOn = exporting?.state === "unavailable" && value === false;
  // What stands against the value however good it is; the badge says there is one.
  const notice =
    (id === "packages_redirect_hosts" && redirectsWarning(t, config)) ||
    (id === "session_archiving" && archivingUnavailable(t, config)) ||
    (exporting && auditExportWarns(exporting) && (
      <AuditExportLine status={exporting} />
    )) ||
    undefined;
  useReveal(blocked);

  return (
    <>
      <SettingRow
        id={id}
        title={title}
        description={lineOf(t, id)}
        badge={
          notice && !blocked ? (
            <Badge variant="amber">{t("isolationChecks.warning")}</Badge>
          ) : undefined
        }
        meta={
          zone
            ? t("setting.budget_time_zone.pending", {
                zone: value as string,
                date: formatTimestamp(zone.applies_from, locale),
                previous: zone.previous,
              })
            : undefined
        }
        details={
          blocked ? (
            <BlockedNotice id={id} />
          ) : (
            (notice ??
            (exporting && exporting.state !== "off" ? (
              <AuditExportLine status={exporting} />
            ) : undefined))
          )
        }
        status={
          cannotTurnOn
            ? t("limits.switch.off")
            : flips || blocked
              ? undefined
              : valueText(id, value)
        }
        warning={blocked ? t("limits.unusable") : undefined}
        locked={withheld}
        opensAll={!blocked && !notice && !zone}
        result={
          flips && save.error ? (
            <RefusalNote>
              {refusalText(t, save.error, LIMITS_PERMISSION, role)}
            </RefusalNote>
          ) : undefined
        }
        control={
          flips ? (
            <Switch
              checked={value as boolean}
              disabled={cannotTurnOn}
              aria-disabled={save.isPending || undefined}
              onCheckedChange={(next) => {
                if (!save.isPending) save.mutate({ value: next });
              }}
            />
          ) : undefined
        }
        actions={
          flips ? undefined : (
            <RowAction
              aria-label={t("limits.changeOf", { name: title })}
              onClick={(event) => {
                save.reset();
                setOpener(event.currentTarget);
              }}
            >
              {t("limits.change")}
            </RowAction>
          )
        }
      />
      {opener ? (
        <LimitDialog
          id={id}
          config={config}
          save={save}
          opener={opener}
          onClose={() => setOpener(null)}
        />
      ) : null}
    </>
  );
}

/** What stays off until a value is saved, and where the unusable one was from. */
function BlockedNotice({ id }: { readonly id: LimitId }) {
  const { t } = useI18n();
  const names: Partial<Record<LimitId, readonly string[]>> = REMOVED_ENV_OF;
  const refused = t(`setting.${id}.refused`);
  return (
    <Alert variant="amber" role="status">
      <AlertDescription>
        {names[id] === undefined
          ? t("limits.blockedSaved", { refused })
          : t("limits.blocked", { env: names[id].join(", "), refused })}
      </AlertDescription>
    </Alert>
  );
}

/** The package download hosts a refusal says a workspace also allows; null for any other refusal. */
function overlapOf(error: ApiError): string[] | null {
  const details = error.details as {
    reason_code?: unknown;
    hosts?: unknown;
  } | null;
  if (details?.reason_code !== "allowed_address_overlap") return null;
  return Array.isArray(details.hosts) ? details.hosts.map(String) : [];
}

/** The range a number must be in, in words. */
export function useRangeText() {
  const { t } = useI18n();
  const numberText = useNumberText();
  return (rule: NumberValue, zero?: string): string => {
    const range = {
      min: numberText(rule, rule.min),
      max: numberText(rule, rule.max),
      step: numberText(rule, 1),
    };
    if (rule.max === Number.POSITIVE_INFINITY)
      return t("limits.rangeFrom", range);
    if (rule.aboveMin) return t("limits.rangeAbove", range);
    return zero === undefined
      ? t("limits.range", range)
      : t("limits.rangeOrZero", { ...range, zero });
  };
}

/** What the text must be, for one the server would refuse or did. */
function useInvalidText(id: LimitId) {
  const { t } = useI18n();
  const role = useRole();
  const rangeText = useRangeText();
  const rule = VALUES[id];
  return (error: ApiError | null): string => {
    switch (rule.kind) {
      case "number":
        return rangeText(rule, "zero" in rule ? zeroText(t, id) : undefined);
      case "group":
        return rangeText(rule.fields.after_days);
      case "zone":
        return t("setting.budget_time_zone.invalid");
      case "lines": {
        const overlap = error && overlapOf(error);
        return overlap
          ? t("networkAccess.redirectOverlap", { hosts: overlap.join(", ") })
          : t("setting.packages_redirect_hosts.invalid", { max: rule.max });
      }
      // A choice is never invalid here; only the server refuses one.
      default:
        return error ? refusalText(t, error, LIMITS_PERMISSION, role) : "";
    }
  };
}

/** One setting's dialog, mounted with each opening. */
function LimitDialog({
  id,
  config,
  save,
  opener,
  onClose,
}: {
  readonly id: LimitId;
  readonly config: InstallationConfig;
  readonly save: Save;
  readonly opener: HTMLElement;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const fieldId = useId();
  const role = useRole();
  const valueText = useValueText();
  const invalidText = useInvalidText(id);
  const rule = VALUES[id];
  const entry = config[id];
  const [draft, setDraft] = useState<Draft>(() => draftOf(rule, entry.value));
  // What the draft was begun on; the settings may be read again meanwhile.
  const [seen, setSeen] = useState<unknown>(entry.value);
  const [readAgain, setReadAgain] = useState(false);
  const { client } = useWerft();
  const cache = useQueryClient();
  const conflict = save.error !== null && settingsChanged(save.error);
  const [invalid, setInvalid] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const value = savedValue(rule, draft);
  const same = (other: unknown) =>
    JSON.stringify(value) === JSON.stringify(other);
  const cleanup = id === "session_cleanup_after_days";
  const deletesMore =
    (value as number) > 0 &&
    (entry.value === 0 || (value as number) < (entry.value as number));

  const change = (next: Draft) => {
    setDraft(next);
    setInvalid(false);
    if (!conflict) save.reset();
  };
  const send = () =>
    save.mutate(
      { value, seen },
      { onSuccess: onClose, onError: () => setConfirming(false) },
    );
  const submit = () => {
    if (conflict) return;
    if (value === null) setInvalid(true);
    else if (same(entry.value) && !entry.blocked) onClose();
    // What the saved period would spare is deleted: said before the save.
    else if (cleanup && deletesMore) setConfirming(true);
    else send();
  };

  const refused = save.error?.code === "BAD_REQUEST";
  const error = invalid || refused ? invalidText(save.error) : undefined;
  const letsGo =
    cleanup &&
    value !== null &&
    (entry.value as number) > 0 &&
    (value === 0 || (value as number) > (entry.value as number));
  const title = nameOf(t, id);
  const props = {
    id: `${fieldId}-value`,
    name: id,
    "aria-invalid": error !== undefined || undefined,
    "aria-describedby": [
      error !== undefined && `${fieldId}-error`,
      letsGo && `${fieldId}-lets-go`,
      `${fieldId}-notes`,
    ]
      .filter(Boolean)
      .join(" "),
  };

  return (
    <>
      <FormDialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        opener={opener}
        pending={save.isPending}
        title={title}
        description={t(`setting.${id}.hint`)}
        error={
          save.error && !refused && !conflict
            ? refusalText(t, save.error, LIMITS_PERMISSION, role)
            : null
        }
        submitLabel={t("limits.save")}
        pendingLabel={t("limits.saving")}
        blocked={conflict && t("agent.conflict.title")}
        onSubmit={submit}
      >
        <div className="flex min-w-0 flex-col gap-2">
          {id === "session_archiving" ? (
            <ArchivingFields
              title={title}
              draft={draft}
              onChange={change}
              props={props}
            />
          ) : (
            <>
              {/* The window's title says it to whoever sees. */}
              <FieldLabel htmlFor={props.id} className="sr-only">
                {title}
              </FieldLabel>
              <SettingField
                value={rule}
                draft={draft}
                onChange={change}
                title={title}
                optionText={(option) => optionText(t, id, option)}
                saved={entry.value}
                props={props}
              />
            </>
          )}
          <FieldError id={`${fieldId}-error`}>{error}</FieldError>
          {same(entry.default) ? null : (
            <Button
              type="button"
              variant="ghost"
              className="self-start"
              onClick={() => change(draftOf(rule, entry.default))}
            >
              {t("limits.useDefault")}
            </Button>
          )}
          {letsGo ? (
            <CleanupLetsGoNotice
              id={`${fieldId}-lets-go`}
              days={entry.value as number}
              off={value === 0}
            />
          ) : null}
          <Notes
            id={`${fieldId}-notes`}
            lines={[
              t(`setting.${id}.detail`),
              t(
                entry.saved || entry.blocked
                  ? "limits.defaultIs"
                  : "limits.defaultApplies",
                { value: valueText(id, entry.default) },
              ),
            ]}
          />
          {conflict ? (
            <SettingsConflict
              read={() =>
                cache.fetchQuery({
                  ...installationConfigQuery(client),
                  staleTime: 0,
                })
              }
              refusal={(failure) =>
                refusalText(t, failure, LIMITS_PERMISSION, role)
              }
              onReloaded={(latest) => {
                setSeen(latest[id].value);
                setReadAgain(true);
                save.reset();
              }}
            />
          ) : readAgain ? (
            <SavedNow
              value={
                Array.isArray(seen) ? seen.join(", ") : valueText(id, seen)
              }
            />
          ) : null}
        </div>
      </FormDialog>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!save.isPending) setConfirming(open);
        }}
        title={t(
          entry.value === 0
            ? "limits.cleanup.confirmTitle"
            : "limits.cleanup.confirmShorter",
        )}
        consequence={
          <span className="flex flex-col gap-2">
            {confirming ? <CleanupDue days={value as number} /> : null}
            {[
              t("limits.cleanup.confirmDelete", {
                days: new Intl.NumberFormat(locale).format(Number(value)),
              }),
              t("limits.cleanup.confirmRestore"),
              t("limits.cleanup.confirmKeep"),
              t("limits.cleanup.confirmSpared"),
            ].map((line) => (
              <span key={line}>{line}</span>
            ))}
          </span>
        }
        confirmLabel={t(
          entry.value === 0 ? "limits.cleanup.confirm" : "limits.save",
        )}
        cancelLabel={t("common.cancel")}
        busy={save.isPending}
        onConfirm={send}
      />
    </>
  );
}

const ARCHIVING = VALUES.session_archiving.fields;

/** What the move job does, and after how long where it does anything. */
function ArchivingFields({
  title,
  draft,
  onChange,
  props,
}: {
  readonly title: string;
  readonly draft: Draft;
  readonly onChange: (draft: Draft) => void;
  readonly props: {
    readonly id: string;
    readonly name: string;
    readonly "aria-invalid": boolean | undefined;
    readonly "aria-describedby": string;
  };
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <RadioGroup
      aria-label={title}
      value={draft.mode ?? ""}
      onValueChange={(mode) => onChange({ ...draft, mode })}
    >
      {ARCHIVING.mode.values.map((mode) => (
        <div key={mode} className="flex min-w-0 flex-col gap-2">
          <Field orientation="horizontal">
            <RadioGroupItem id={`${id}-${mode}`} value={mode} />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${mode}`} className="font-normal">
                {t(`setting.session_archiving.option.${mode}`)}
              </FieldLabel>
              {mode === "off" ? null : (
                <FieldDescription>
                  {t(`setting.session_archiving.note.${mode}`)}
                </FieldDescription>
              )}
            </FieldContent>
          </Field>
          {mode === draft.mode && mode !== "off" ? (
            <div className="flex min-w-0 flex-col gap-1 pl-6">
              <FieldLabel htmlFor={props.id}>
                {t("setting.session_archiving.days")}
              </FieldLabel>
              <SettingField
                value={ARCHIVING.after_days}
                draft={draft}
                onChange={onChange}
                title={t("setting.session_archiving.days")}
                props={props}
              />
            </div>
          ) : null}
        </div>
      ))}
    </RadioGroup>
  );
}

/** Why nothing is moved on this installation, whatever is saved. */
function archivingUnavailable(
  t: Translate,
  { session_archive: archive }: InstallationConfig,
) {
  if (archive.available) return undefined;
  return (
    <Alert variant="amber" role="status">
      <AlertDescription>
        {t(`limits.archive.unavailable.${archive.reason ?? "unversioned"}`)}
      </AlertDescription>
    </Alert>
  );
}

const SAVED_REFUSALS = {
  credential_route_host: "networkAccess.savedRefusal.credential_route_host",
  packages_redirect_host: "networkAccess.savedRefusal.packages_redirect_host",
  resolves_to_private: "networkAccess.savedRefusal.resolves_to_private",
} as const;

/**
 * Saved allowed addresses the console would refuse now, kept from before
 * saving refused them. An older API sends only those also in this list.
 */
function redirectsWarning(t: Translate, config: InstallationConfig) {
  const refusals = config.allowed_address_refusals;
  const overlaps = config.packages_redirect_overlaps ?? [];
  if ((refusals ?? overlaps).length === 0) return undefined;
  return (
    <Alert variant="amber" role="status">
      <AlertDescription>
        {refusals === undefined
          ? t("networkAccess.redirectOverlapping", {
              hosts: overlaps.join(", "),
            })
          : t("networkAccess.savedRefusals", {
              hosts: refusals
                .map(({ host, reason }) =>
                  // A newer API can name a reason this web does not know.
                  Object.hasOwn(SAVED_REFUSALS, reason)
                    ? `${host} (${t(SAVED_REFUSALS[reason])})`
                    : `${host} (${reason})`,
                )
                .join(", "),
            })}
      </AlertDescription>
    </Alert>
  );
}

/** How many sessions a period, in days, leaves to be deleted. */
function useUnusedSessions(days: number) {
  const { client } = useWerft();
  return useQuery({
    queryKey: scopedKey(client, "unused-sessions", `${days}`),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/unused-sessions", {
          params: { query: { after_days: days } },
        }),
      ) as Promise<UnusedSessions>,
    // It is what the next run takes, so it is counted again for each window.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** How many sessions the period takes as soon as it is saved. */
function CleanupDue({ days }: { readonly days: number }) {
  const { t, locale } = useI18n();
  const read = useUnusedSessions(days);
  const number = new Intl.NumberFormat(locale);
  return (
    <output className="font-medium text-foreground">
      {read.data
        ? t(
            read.data.more
              ? "limits.cleanup.dueMore"
              : read.data.due > 0
                ? "limits.cleanup.due"
                : "limits.cleanup.dueNone",
            { count: number.format(read.data.due), days: number.format(days) },
          )
        : t(
            read.error
              ? "limits.cleanup.dueUnknown"
              : "limits.cleanup.dueCounting",
          )}
    </output>
  );
}

/**
 * Which booked deletions a save lets go: said while 0 or a longer period is
 * typed over `days`, the saved one. How many a longer one lets go is not
 * counted.
 */
function CleanupLetsGoNotice({
  id,
  days,
  off,
}: {
  readonly id: string;
  readonly days: number;
  readonly off: boolean;
}) {
  const { t, locale } = useI18n();
  const lists = useHasPermission("session.workspace_list");
  const count = useUnusedSessions(days).data?.booked;
  if (count === 0) return null;
  return (
    <Alert variant="amber" role="status">
      <AlertDescription id={id}>
        {!off
          ? t("limits.cleanup.longer")
          : count === undefined
            ? t("limits.cleanup.offPlain")
            : t("limits.cleanup.offCount", {
                count: new Intl.NumberFormat(locale).format(count),
              })}
      </AlertDescription>
      {lists ? (
        <AlertDescription>
          <TextLink asChild underline="always">
            <Link to="/sessions/hidden">{t("limits.cleanup.offLink")}</Link>
          </TextLink>
        </AlertDescription>
      ) : null}
    </Alert>
  );
}
