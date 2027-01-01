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
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConfirmDialog,
  FieldError,
  FieldLabel,
  formatTimestamp,
  Input,
  MoreLink,
  NativeSelect,
  NativeSelectOption,
  Page,
  RefusalNote,
  RowAction,
  RowList,
  SettingRow,
  SettingsSection,
  Skeleton,
  Switch,
  Text,
  Textarea,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import {
  refusalText,
  useHasPermission,
  useRole,
  useWithheldReason,
} from "../auth/guard.tsx";
import { settingsChanged } from "../components/agent-settings-conflict.tsx";
import { Notes } from "../components/form-row.tsx";
import { DiskQuotaNotice } from "../components/installation-notices.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { LockedNote } from "../components/locked-note.tsx";
import {
  SavedNow,
  SettingsConflict,
} from "../components/settings-conflict.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { SectionNavLayout } from "./agent-detail/section-nav.tsx";
import {
  AuditExportLine,
  installationConfigQuery,
} from "./audit-export-status.tsx";
import {
  type Draft,
  draftOf,
  inUnits,
  type LimitName,
  limitOf,
  type NumberRule,
  REDIRECT_HOSTS_MAX,
  SECTION_ROWS,
  savedValue,
  type Unit,
  unitsOf,
} from "./execution-limits-data.ts";
import { INSTALLATION_READ } from "./execution-now.tsx";
import { hasIsolationChecks, IsolationChecks } from "./isolation-checks.tsx";
import { sectionTarget } from "./section-target.ts";
import { FormDialog } from "./settings-entries.tsx";

const PERMISSION = "installation.settings.manage";

type Save = UseMutationResult<
  UpdateInstallationConfigResponse,
  ApiError,
  {
    readonly value: unknown;
    /** What a list was changed from; a single value needs none. */
    readonly seen?: unknown;
  }
>;

const entryOf = (config: InstallationConfig, name: LimitName) =>
  config[limitOf(name).key];

/** The rows an API older than this page may answer without stay off it. */
const answered = (config: InstallationConfig, names: readonly LimitName[]) =>
  names.filter((name) => entryOf(config, name) !== undefined);

/** The session rules: the workspace owners'. */
export function ExecutionLimitsScreen() {
  const { t } = useI18n();
  if (!useHasPermission(PERMISSION))
    return (
      <Page title={t("menu.limits")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return (
    <Page title={t("menu.limits")} description={t("limits.description")}>
      <ToastProvider dismissLabel={t("common.dismiss")}>
        <SessionRules />
      </ToastProvider>
    </Page>
  );
}

function SessionRules() {
  const { t } = useI18n();
  const { client } = useWerft();
  const readsUse = useHasPermission(INSTALLATION_READ);
  const listsCleanups = useHasPermission("session.workspace_list");
  const read = useQuery(installationConfigQuery(client));
  if (read.isPending)
    return <Skeleton width="50%" label={t("status.loading.title")} />;
  if (read.isError)
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  const config = read.data;
  const unusable = answered(config, Object.values(SECTION_ROWS).flat()).filter(
    (name) => entryOf(config, name).blocked,
  );
  const rows = (names: readonly LimitName[]) =>
    answered(config, names).map((name) => (
      <LimitRow key={name} name={name} config={config} />
    ));
  const archive = config.session_archive;
  // Absent from an API older than the field.
  const floor = config.lowest_isolation_level;

  return (
    <SectionNavLayout
      label={t("limits.sections")}
      groups={[
        {
          items: [
            { id: "time", label: t("limits.section.time") },
            { id: "cost", label: t("limits.section.cost") },
            { id: "share", label: t("limits.section.share") },
            ...(floor
              ? [{ id: "isolation", label: t("session.isolation.title") }]
              : []),
            ...(hasIsolationChecks(config)
              ? [{ id: "isolation-checks", label: t("isolationChecks.title") }]
              : []),
            { id: "keep", label: t("limits.section.keep") },
            { id: "clean", label: t("limits.section.clean") },
            { id: "programs", label: t("menu.runtimePackages") },
            { id: "advanced", label: t("limits.section.advanced") },
          ],
        },
      ]}
    >
      {unusable.length > 0 ? (
        <Alert variant="amber" role="status">
          <AlertDescription>
            {t("limits.unusableRows", {
              names: unusable
                .map((name) => t(`limits.${name}.title`))
                .join(", "),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
      <SettingsSection
        {...sectionTarget("time")}
        title={t("limits.section.time")}
        rows={rows(SECTION_ROWS.time)}
      />
      <SettingsSection
        {...sectionTarget("cost")}
        title={t("limits.section.cost")}
        rows={rows(SECTION_ROWS.cost)}
      />
      <SettingsSection
        {...sectionTarget("share")}
        title={t("limits.section.share")}
        description={t("limits.section.share.description")}
        actions={
          readsUse ? (
            <MoreLink asChild size="control" arrow>
              <Link to="/operations">{t("limits.running")}</Link>
            </MoreLink>
          ) : null
        }
        rows={
          <>
            {rows(SECTION_ROWS.share)}
            <TurnsRow config={config} />
          </>
        }
      />
      {floor ? (
        <SettingsSection
          {...sectionTarget("isolation")}
          title={t("session.isolation.title")}
          rows={
            <SettingRow
              title={t("limits.isolation.title")}
              description={t("limits.isolation.hint")}
              actions={
                <Text as="span" variant="sub">
                  {t(`session.isolation.level.${floor}`)}
                </Text>
              }
            />
          }
        />
      ) : null}
      <IsolationChecks config={config} />
      <SettingsSection
        {...sectionTarget("keep")}
        title={t("limits.section.keep")}
        description={t("limits.section.keep.description")}
      >
        <DiskQuotaNotice />
        <RowList variant="joined" aria-label={t("limits.section.keep")}>
          {rows(SECTION_ROWS.keep)}
        </RowList>
        <SettingsSection
          titleAs="h3"
          title={t("limits.section.history")}
          rows={rows(SECTION_ROWS.history)}
        >
          {archive.available ? null : (
            <Alert variant="amber" role="status">
              <AlertDescription>
                {t(
                  `limits.archive.unavailable.${archive.reason ?? "unversioned"}`,
                )}
              </AlertDescription>
            </Alert>
          )}
        </SettingsSection>
      </SettingsSection>
      <SettingsSection
        {...sectionTarget("clean")}
        title={t("limits.section.clean")}
        actions={
          listsCleanups ? (
            <MoreLink asChild size="control" arrow>
              <Link to="/sessions/hidden">{t("menu.hiddenConversations")}</Link>
            </MoreLink>
          ) : null
        }
        rows={rows(SECTION_ROWS.clean)}
      />
      <SettingsSection
        {...sectionTarget("programs")}
        title={t("menu.runtimePackages")}
        rows={
          <>
            <SettingRow
              title={t("limits.packages.title")}
              actions={
                <RowAction asChild once={false}>
                  <Link to="/settings/workspace/runtime/packages">
                    {t("runtimePackages.open")}
                  </Link>
                </RowAction>
              }
            />
            {rows(SECTION_ROWS.programs)}
          </>
        }
      />
      <SettingsSection
        {...sectionTarget("advanced")}
        title={t("limits.section.advanced")}
        description={t("limits.section.advanced.description")}
      >
        <SettingsSection
          titleAs="h3"
          title={t("limits.section.server")}
          rows={rows(SECTION_ROWS.server)}
        />
        <SettingsSection
          titleAs="h3"
          title={t("limits.section.trace")}
          description={t("limits.section.trace.description")}
          rows={rows(SECTION_ROWS.trace)}
        />
      </SettingsSection>
    </SectionNavLayout>
  );
}

/** A number in the largest unit it is a whole number of. */
function numberText(
  t: Translate,
  locale: string,
  name: LimitName,
  rule: NumberRule,
  value: number,
): string {
  if (rule.zero && value === 0) return zeroText(t, name);
  const { count, unit } = inUnits(rule, value);
  if (unit === "usd")
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: 20,
    }).format(count);
  return t(`limits.unit.${unit}`, {
    value: new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(
      count,
    ),
  });
}

const zeroText = (t: Translate, name: LimitName) =>
  t(`limits.${name as "tokens" | "archive" | "cleanup"}.zero`);

const optionText = (t: Translate, name: LimitName, value: unknown) =>
  t(
    `limits.${name}.option.${value}` as
      | "limits.enforce.option.warn"
      | "limits.archiveMode.option.true",
  );

/** A value as the row and the dialog's notes read it out. */
export function useValueText() {
  const { t, locale } = useI18n();
  return (name: LimitName, value: unknown): string => {
    const { rule } = limitOf(name);
    switch (rule.kind) {
      case "number":
        return numberText(t, locale, name, rule, value as number);
      case "switch":
        return t(value ? "limits.switch.on" : "limits.switch.off");
      case "choice":
        return optionText(t, name, value);
      case "utcTime":
        return `UTC ${draftOf(rule, value).text}`;
      case "hosts": {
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
function useSaveLimit(name: LimitName): Save {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn: ({ value, seen }) =>
      unwrap(
        client.PATCH("/v1/installation-config", {
          body: {
            [limitOf(name).key]: value,
            ...(name === "redirects"
              ? { expected_packages_redirect_hosts: seen as string[] }
              : {}),
          },
        }),
      ),
    onSuccess: ({ receipt_id: _receipt, ...next }) => {
      cache.setQueryData<InstallationConfig>(
        installationConfigQuery(client).queryKey,
        next,
      );
      notify(t("limits.saved", { name: t(`limits.${name}.title`) }));
    },
  });
}

/**
 * What a row says when its name alone does not tell what happens; the rest
 * is in the dialog its button opens.
 */
const SAID: Partial<Record<LimitName, MessageKey>> = {
  wait: "limits.wait.row",
  stall: "limits.stall.row",
  idle: "limits.idle.row",
  cost: "limits.cost.row",
  budgetTimeZone: "limits.budgetTimeZone.row",
  share: "limits.share.row",
  warmSeats: "limits.warmSeats.row",
  hold: "limits.hold.hint",
  longTurn: "limits.longTurn.hint",
  stopped: "limits.stopped.hint",
  paused: "limits.paused.hint",
  detached: "limits.detached.hint",
  checkpoint: "limits.checkpoint.hint",
  storage: "limits.storage.row",
  archive: "limits.archive.hint",
  cleanup: "limits.cleanup.hint",
  inputHold: "limits.inputHold.hint",
  replyWait: "limits.replyWait.hint",
  channelKind: "limits.channelKind.hint",
  redirects: "limits.redirects.row",
  ingestMinuteBytes: "limits.ingestMinuteBytes.hint",
};

/** One setting of the installation; the audit log's copy is on its own page. */
export function LimitRow({
  name,
  config,
}: {
  readonly name: LimitName;
  readonly config: InstallationConfig;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const role = useRole();
  const valueText = useValueText();
  const withheld = useWithheldReason(
    name === "cleanup" ? "session_cleanup.manage" : PERMISSION,
  );
  const save = useSaveLimit(name);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const { env, rule } = limitOf(name);
  const { value, blocked } = entryOf(config, name);
  const title = t(`limits.${name}.title`);
  const zone = name === "budgetTimeZone" && config.budget_time_zone_change;
  // A switch with no usable value has no side to show: it is chosen instead.
  const flips = rule.kind === "switch" && !blocked;
  const said = SAID[name];
  const exporting = name === "auditExport" ? config.audit_export : undefined;
  // The server refuses it on; one left on can still be turned off.
  const cannotTurnOn = exporting?.state === "unavailable" && value === false;

  return (
    <>
      <SettingRow
        title={title}
        description={flips ? t(`limits.${name}.hint`) : said && t(said)}
        badge={
          blocked ? (
            <Badge variant="amber">{t("limits.unusable")}</Badge>
          ) : undefined
        }
        meta={
          <>
            {blocked ? (
              <Alert variant="amber" role="status">
                <AlertDescription>
                  {env === undefined
                    ? t("limits.blockedSaved", {
                        refused: t(`limits.${name}.refused`),
                      })
                    : t("limits.blocked", {
                        env,
                        refused: t(`limits.${name}.refused`),
                      })}
                </AlertDescription>
              </Alert>
            ) : null}
            {zone ? (
              <Text variant="meta">
                {t("limits.budgetTimeZone.pending", {
                  zone: value as string,
                  date: formatTimestamp(zone.applies_from, locale),
                  previous: zone.previous,
                })}
              </Text>
            ) : null}
            {name === "redirects" ? <RedirectsWarning config={config} /> : null}
            {exporting ? <AuditExportLine status={exporting} /> : null}
            <LockedNote id={`${id}-withheld`} reason={withheld} />
            {flips && save.error ? (
              <RefusalNote>
                {refusalText(t, save.error, PERMISSION, role)}
              </RefusalNote>
            ) : null}
          </>
        }
        status={
          flips ? (
            <Text as="span" variant="sub" aria-hidden="true">
              {valueText(name, value)}
            </Text>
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
            <>
              <Text
                as="span"
                variant="sub"
                className="wrap-anywhere text-right max-sm:max-w-32"
              >
                {blocked ? t("limits.none") : valueText(name, value)}
              </Text>
              <RowAction
                aria-label={t("limits.changeOf", { name: title })}
                aria-describedby={withheld ? `${id}-withheld` : undefined}
                disabled={withheld !== undefined}
                onClick={(event) => {
                  save.reset();
                  setOpener(event.currentTarget);
                }}
              >
                {t("limits.change")}
              </RowAction>
            </>
          )
        }
      />
      {opener ? (
        <LimitDialog
          name={name}
          config={config}
          save={save}
          opener={opener}
          onClose={() => setOpener(null)}
        />
      ) : null}
    </>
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

/** What the text must be, for one the server would refuse or did. */
function useInvalidText(name: LimitName) {
  const { t, locale } = useI18n();
  const role = useRole();
  const { rule } = limitOf(name);
  return (error: ApiError | null): string => {
    switch (rule.kind) {
      case "number": {
        const text = (value: number) =>
          numberText(t, locale, name, rule, value);
        const [min, max] = [text(rule.min), text(rule.max)];
        if (rule.aboveMin) return t("limits.rangeAbove", { min, max });
        const step = text(1);
        return rule.zero
          ? t("limits.rangeOrZero", {
              zero: zeroText(t, name),
              min,
              max,
              step,
            })
          : t("limits.range", { min, max, step });
      }
      case "utcTime":
        return t("limits.channelKind.invalid");
      case "zone":
        return t("limits.budgetTimeZone.invalid");
      case "hosts": {
        const overlap = error && overlapOf(error);
        return overlap
          ? t("networkAccess.redirectOverlap", { hosts: overlap.join(", ") })
          : t("limits.redirects.invalid", { max: REDIRECT_HOSTS_MAX });
      }
      // A choice is never invalid here; only the server refuses one.
      default:
        return error ? refusalText(t, error, PERMISSION, role) : "";
    }
  };
}

/** One setting's dialog, mounted with each opening. */
function LimitDialog({
  name,
  config,
  save,
  opener,
  onClose,
}: {
  readonly name: LimitName;
  readonly config: InstallationConfig;
  readonly save: Save;
  readonly opener: HTMLElement;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const role = useRole();
  const valueText = useValueText();
  const invalidText = useInvalidText(name);
  const { rule } = limitOf(name);
  const entry = entryOf(config, name);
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
    else if (name === "cleanup" && deletesMore) setConfirming(true);
    else send();
  };

  const refused = save.error?.code === "BAD_REQUEST";
  const error = invalid || refused ? invalidText(save.error) : undefined;
  const turningOff =
    name === "cleanup" && value === 0 && (entry.value as number) > 0;
  const title = t(`limits.${name}.title`);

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
        description={t(`limits.${name}.hint`)}
        error={
          save.error && !refused && !conflict
            ? refusalText(t, save.error, PERMISSION, role)
            : null
        }
        submitLabel={t("limits.save")}
        pendingLabel={t("limits.saving")}
        blocked={conflict && t("agent.conflict.title")}
        onSubmit={submit}
      >
        <div className="flex min-w-0 flex-col gap-2">
          {/* The window's title says it to whoever sees. */}
          <FieldLabel htmlFor={`${id}-value`} className="sr-only">
            {title}
          </FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <LimitControl
              name={name}
              draft={draft}
              saved={entry.value}
              onChange={change}
              props={{
                id: `${id}-value`,
                "aria-invalid": error !== undefined || undefined,
                "aria-describedby": [
                  error !== undefined && `${id}-error`,
                  turningOff && `${id}-off`,
                  `${id}-notes`,
                ]
                  .filter(Boolean)
                  .join(" "),
              }}
            />
            {same(entry.default) ? null : (
              <Button
                type="button"
                variant="ghost"
                onClick={() => change(draftOf(rule, entry.default))}
              >
                {t("limits.useDefault")}
              </Button>
            )}
          </div>
          <FieldError id={`${id}-error`}>{error}</FieldError>
          {turningOff ? (
            <CleanupOffNotice id={`${id}-off`} days={entry.value as number} />
          ) : null}
          <Notes
            id={`${id}-notes`}
            lines={[
              t(`limits.${name}.detail`),
              t(
                entry.saved || entry.blocked
                  ? "limits.defaultIs"
                  : "limits.defaultApplies",
                { value: valueText(name, entry.default) },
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
              refusal={(failure) => refusalText(t, failure, PERMISSION, role)}
              onReloaded={(latest) => {
                setSeen(entryOf(latest, name).value);
                setReadAgain(true);
                save.reset();
              }}
            />
          ) : readAgain ? (
            // Only the hosts are sent with what they were changed from.
            <SavedNow value={(seen as string[]).join(", ")} />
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

/** The runtime's IANA zones, UTC first, and the saved one if it lacks it. */
const zoneChoices = (saved: string) => [
  ...new Set(["UTC", saved, ...Intl.supportedValuesOf("timeZone")]),
];

function LimitControl({
  name,
  draft,
  saved,
  onChange,
  props,
}: {
  readonly name: LimitName;
  readonly draft: Draft;
  readonly saved: unknown;
  readonly onChange: (draft: Draft) => void;
  readonly props: {
    readonly id: string;
    readonly "aria-invalid": boolean | undefined;
    readonly "aria-describedby": string;
  };
}) {
  const { t } = useI18n();
  const { key, rule } = limitOf(name);
  const typed = (event: { target: { value: string } }) =>
    onChange({ ...draft, text: event.target.value });
  const shared = { ...props, name: key, value: draft.text, onChange: typed };
  const select = (choices: readonly (readonly [string, string])[]) => (
    <NativeSelect {...shared}>
      {choices.map(([value, label]) => (
        <NativeSelectOption key={value} value={value}>
          {label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );

  if (rule.kind === "zone")
    return select(zoneChoices(saved as string).map((zone) => [zone, zone]));
  if (rule.kind === "choice")
    return select(
      rule.values.map((value) => [`${value}`, optionText(t, name, value)]),
    );
  if (rule.kind === "switch")
    return select([
      ["true", t("limits.switch.on")],
      ["false", t("limits.switch.off")],
    ]);
  if (rule.kind === "hosts")
    return (
      <Textarea {...shared} rows={4} spellCheck={false} autoCapitalize="off" />
    );
  if (rule.kind === "utcTime")
    return <Input {...shared} className="max-w-40" placeholder="HH:MM" />;
  const units = unitsOf(rule).map(([unit]) => unit);
  const unitText = (unit: Unit) =>
    t(`limits.unit.${unit}`, { value: "" }).trim();
  return (
    <>
      <Input
        {...shared}
        className="max-w-40"
        type="number"
        inputMode="decimal"
        // The range is said in words on a refusal, not in the browser's.
        step="any"
      />
      {units.length > 1 ? (
        <NativeSelect
          aria-label={t("limits.unitOf", { name: t(`limits.${name}.title`) })}
          value={draft.unit}
          onChange={(event) =>
            onChange({ ...draft, unit: event.target.value as Unit })
          }
        >
          {units.map((unit) => (
            <NativeSelectOption key={unit} value={unit}>
              {unitText(unit)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : (
        <Text as="span" variant="sub">
          {unitText(units[0] as Unit)}
        </Text>
      )}
    </>
  );
}

/** How many conversations the response servers answer at once; nothing to change. */
function TurnsRow({ config }: { readonly config: InstallationConfig }) {
  const { t, locale } = useI18n();
  const number = new Intl.NumberFormat(locale);
  // Null while no server has said; absent from an API older than the field.
  const turns = config.conversation_turns_at_once ?? null;
  const runtimes = config.conversation_runtimes ?? 1;
  const reportedAt = config.conversation_turns_reported_at ?? null;
  const lines: ReactNode[] =
    turns === null
      ? [t("limits.conversationTurns.unknown")]
      : [
          runtimes > 1 &&
            t("limits.conversationTurns.runtimes", {
              runtimes: number.format(runtimes),
            }),
          reportedAt !== null &&
            t("limits.conversationTurns.reportedAt", {
              at: formatTimestamp(reportedAt, locale),
            }),
        ];
  return (
    <SettingRow
      title={t("limits.conversationTurns.title")}
      description={t("limits.conversationTurns.hint")}
      meta={lines.filter(Boolean).map((line) => (
        <Text key={`${line}`} variant="meta">
          {line}
        </Text>
      ))}
      actions={
        turns === null ? undefined : (
          <Text as="span" variant="sub">
            {t("limits.conversationTurns.value", {
              turns: number.format(turns),
            })}
          </Text>
        )
      }
    />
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
function RedirectsWarning({ config }: { readonly config: InstallationConfig }) {
  const { t } = useI18n();
  const refusals = config.allowed_address_refusals;
  const overlaps = config.packages_redirect_overlaps ?? [];
  if ((refusals ?? overlaps).length === 0) return null;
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
 * Turning it off books no deletion more, and calls none off that is booked:
 * said while 0 is typed over a period.
 */
function CleanupOffNotice({
  id,
  days,
}: {
  readonly id: string;
  readonly days: number;
}) {
  const { t, locale } = useI18n();
  const lists = useHasPermission("session.workspace_list");
  const count = useUnusedSessions(days).data?.booked;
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
            <Link to="/sessions/hidden">{t("limits.cleanup.offLink")}</Link>
          </TextLink>
        </AlertDescription>
      ) : null}
    </Alert>
  );
}
