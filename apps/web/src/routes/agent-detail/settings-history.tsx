import type { components } from "@werft-ai/client";
import type {
  AgentDetail,
  AutoModeAllowRuleChanges,
  SavedSettings,
} from "@werft-ai/contracts";
import {
  Badge,
  ConfirmDialog,
  EmptyState,
  formatSettingLabel,
  RelativeTime,
  RowAction,
  SettingsSection,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import {
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
} from "../../auth/limits.ts";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { MemberPhoto } from "../../components/agent-avatar.tsx";
import { useAllowRuleChanges } from "../../components/allow-rules-data.ts";
import { MoreFailure } from "../../components/paged-list-footer.tsx";
import { usePeopleNames } from "../../components/people-names.ts";
import { settingsLine } from "../../components/settings-id.tsx";
import {
  PHONE_LINE,
  PHONE_ROW,
  WRAPPED_CELL,
} from "../../components/stacked-cells.ts";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import {
  mcpChange,
  receiptTitle,
  useAgentGitHubActivity,
} from "./github-activity.ts";
import {
  previousSettings,
  rollbackChanges,
  type SettingsChange,
  settingsChanges,
} from "./settings-changes.ts";
import {
  SettingsChangeList,
  SettingsChangesSummary,
} from "./settings-changes-view.tsx";
import { useWholeHistory } from "./whole-history.ts";

// Drawn as rows, the time and the row's button share the first line.
const WHEN_CELL =
  "whitespace-normal py-2 tabular-nums as-rows:order-first as-rows:first:pl-0";

/** The connection the agent runs on now: its active settings', else its newest. */
export function settingsConnection(detail: AgentDetail): string | undefined {
  const active = detail.settings_history.find(
    (settings) => settings.id === detail.agent.active_settings_id,
  );
  return (active ?? detail.settings_history.at(-1))?.connection_id;
}

/**
 * The settings the agent has run on. One saved but never the current
 * settings is left out; the active one stays even from an API from before
 * `activated_at`.
 */
const everUsed = (detail: AgentDetail) =>
  detail.settings_history.filter(
    (settings) =>
      settings.activated_at != null ||
      settings.id === detail.agent.active_settings_id,
  );

type Receipt = components["schemas"]["Receipt"];

/**
 * What the settings' instruction file costs or lacks: unread, refused, or so
 * long that every run pays for it. A long file only warns; the settings and
 * their sessions go ahead.
 */
function InstructionsNote({ settings }: { readonly settings: SavedSettings }) {
  const { t, locale } = useI18n();
  // `== null`: an API from before the snapshot omits it mid-rollout.
  const snapshot = settings.instructions_snapshot;
  if (snapshot == null) return null;
  // Null on settings made before the length was kept: no warning.
  const length = settings.instructions_length ?? null;
  const note =
    snapshot.kind === "read_failed"
      ? t("agent.settingsHistory.instructionsReadFailed")
      : snapshot.kind === "refused"
        ? t("agent.settingsHistory.instructionsRefused", {
            size: REPOSITORY_INSTRUCTIONS_MAX_BYTES / 1024,
          })
        : length !== null && length > REPOSITORY_INSTRUCTIONS_WARN_LENGTH
          ? t("agent.settingsHistory.instructionsLong", {
              length: length.toLocaleString(locale),
              warn: REPOSITORY_INSTRUCTIONS_WARN_LENGTH.toLocaleString(locale),
            })
          : null;
  const secret =
    snapshot.kind === "text" && snapshot.secret_lines?.length
      ? t("agent.settingsHistory.instructionsSecret", {
          file: snapshot.file,
          lines: snapshot.secret_lines.join(", "),
        })
      : null;
  return (
    <>
      {[note, secret].map(
        (text) =>
          text !== null && (
            <Text key={text} as="span" variant="sub" className="wrap-anywhere">
              {text}
            </Text>
          ),
      )}
    </>
  );
}

type AllowRuleChange = AutoModeAllowRuleChanges["items"][number];

const ALLOW_RULE_CHANGED = {
  added: "allowRules.changed.added",
  edited: "allowRules.changed.edited",
  deleted: "allowRules.changed.deleted",
} as const satisfies Record<AllowRuleChange["change"], MessageKey>;

function AllowRuleChangeLines({
  change,
}: {
  readonly change: AllowRuleChange;
}) {
  const { t } = useI18n();
  const line = (label: MessageKey, text: string | null) =>
    text === null ? null : (
      <Text
        as="span"
        variant="meta"
        className="whitespace-pre-wrap wrap-anywhere"
      >
        {t(label)}: {text}
      </Text>
    );
  return (
    <>
      {line("agentAccess.activity.before", change.text_before)}
      {line("agentAccess.activity.after", change.text_after)}
    </>
  );
}

function McpChangeLines({ receipt }: { readonly receipt: Receipt }) {
  const { t } = useI18n();
  const change = mcpChange(receipt, t);
  return (
    <>
      <Text as="span" variant="meta" className="wrap-anywhere">
        {change.before === null
          ? t("agentAccess.activity.first")
          : `${t("agentAccess.activity.before")}: ${change.before}`}
      </Text>
      <Text as="span" variant="meta" className="wrap-anywhere">
        {t("agentAccess.activity.after")}: {change.after}
      </Text>
    </>
  );
}

type Entry =
  | {
      readonly kind: "settings";
      readonly at: string;
      readonly item: SavedSettings;
    }
  | { readonly kind: "access"; readonly at: string; readonly item: Receipt }
  | {
      readonly kind: "allowRule";
      readonly at: string;
      readonly item: AllowRuleChange;
    };

export function SettingsHistory({
  detail: held,
  result,
  activating,
  onActivate,
  shown,
}: {
  readonly detail: AgentDetail;
  readonly result: ReactNode;
  readonly activating: string | undefined;
  readonly onActivate: (settings: SavedSettings) => void;
  /** Whether the tab is open; every tab stays mounted. */
  readonly shown: boolean;
}) {
  const { t, locale } = useI18n();
  const manages = useManagesAgent();
  const [confirming, setConfirming] = useState<SavedSettings | null>(null);
  const { detail, older } = useWholeHistory(held, shown);
  const used = everUsed(detail);
  const labels = used.flatMap((item) => (item.label ? [item.label] : []));
  const activity = useAgentGitHubActivity(detail.agent.id, shown);
  const allowRules = useAllowRuleChanges(detail.agent.id, shown);
  const known = [
    ...(detail.people ?? []),
    ...(activity.data?.people ?? []),
    ...(allowRules.data?.people ?? []),
  ];
  const names = usePeopleNames(known);
  const people = new Map(known.map((person) => [person.user_id, person]));
  const nameOf = (userId: string | null | undefined) =>
    userId
      ? (names.get(userId) ?? t("agent.settingsHistory.byMember"))
      : t("agent.settingsHistory.byUnknown");
  const madeBy = (by: string, userId?: string | null) => {
    const maker = userId ? people.get(userId) : undefined;
    return (
      <TableCell keepOnPhone className={PHONE_LINE}>
        <span className="flex min-w-0 items-center gap-2">
          {maker ? (
            <MemberPhoto
              name={maker.display_name ?? by}
              photo={maker.photo_url}
            />
          ) : null}
          <span className="truncate">{by}</span>
        </span>
      </TableCell>
    );
  };
  const entries: Entry[] = [
    ...used.map(
      (item): Entry => ({ kind: "settings", at: item.created_at, item }),
    ),
    ...(activity.data?.items ?? [])
      .filter(
        (receipt) =>
          (receipt.operation === "set_agent_github" ||
            receipt.operation === "set_agent_mcp") &&
          receipt.status !== "failed",
      )
      .map((item): Entry => ({ kind: "access", at: item.created_at, item })),
    ...(allowRules.data?.items ?? []).map(
      (item): Entry => ({ kind: "allowRule", at: item.changed_at, item }),
    ),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const cards = new Map(detail.versions.map((v) => [v.id, v.card]));
  const cardOf = (versionId: string) => cards.get(versionId);
  const current = detail.settings_history.find(
    ({ id }) => id === detail.agent.active_settings_id,
  );
  const at = (iso: string) => <RelativeTime value={iso} locale={locale} />;

  return (
    <SettingsSection
      title={t("menu.history")}
      description={t("agent.settingsHistory.auto")}
    >
      {result}
      {/* `?? []`: an API from before the field omits it mid-rollout. */}
      {(detail.unreadable_settings ?? []).map((item) => (
        <Text
          key={item.id}
          as="p"
          variant="sub"
          className="wrap-anywhere"
          data-unreadable-settings={item.id}
        >
          {settingsLine(
            (vars) =>
              t(
                item.id === detail.agent.active_settings_id
                  ? "agent.settingsHistory.unreadableActive"
                  : "agent.settingsHistory.unreadable",
                vars,
              ),
            item.id,
          )}
        </Text>
      ))}
      {entries.length === 0 ? (
        <EmptyState
          title={t("agent.settingsHistory.empty")}
          description={t("agent.settingsHistory.emptyBody")}
        />
      ) : (
        <TableContainer label={t("menu.history")}>
          <Table aria-label={t("menu.history")} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={1}>
                  {t("agent.settingsHistory.colWhen")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("agent.settingsHistory.colBy")}
                </TableHead>
                <TableHead scope="col" ratio={3}>
                  {t("agent.settingsHistory.colWhat")}
                </TableHead>
                <TableHead scope="col" ratio={0} variant="actions">
                  <span className="sr-only">
                    {t("agent.settingsHistory.colActions")}
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => {
                if (entry.kind === "allowRule") {
                  const { item } = entry;
                  return (
                    <TableRow
                      key={item.receipt_id}
                      data-kind="allow-rule"
                      className={PHONE_ROW}
                    >
                      <TableCell className={WHEN_CELL}>
                        {at(item.changed_at)}
                      </TableCell>
                      {madeBy(nameOf(item.changed_by), item.changed_by)}
                      <TableCell keepOnPhone className={WRAPPED_CELL}>
                        <div className="flex min-w-0 flex-col gap-[var(--werft-row-line-gap)]">
                          <Text as="span" weight="medium">
                            {t(ALLOW_RULE_CHANGED[item.change])}
                          </Text>
                          <AllowRuleChangeLines change={item} />
                          <Text as="span" variant="meta">
                            {t("agent.settingsHistory.accessKept")}
                          </Text>
                        </div>
                      </TableCell>
                      <TableCell variant="actions">{null}</TableCell>
                    </TableRow>
                  );
                }
                if (entry.kind === "access") {
                  const { actor } = entry.item;
                  return (
                    <TableRow
                      key={entry.item.id}
                      data-kind="access"
                      className={PHONE_ROW}
                    >
                      <TableCell className={WHEN_CELL}>
                        {at(entry.item.created_at)}
                      </TableCell>
                      {actor?.principal.kind === "api_key"
                        ? madeBy(
                            t("auditLog.actor.apiKey", {
                              id: actor.principal.id.slice(0, 8),
                            }),
                          )
                        : madeBy(
                            nameOf(actor?.actor_user_id),
                            actor?.actor_user_id,
                          )}
                      <TableCell keepOnPhone className={WRAPPED_CELL}>
                        <div className="flex min-w-0 flex-col gap-[var(--werft-row-line-gap)]">
                          <Text as="span" weight="medium">
                            {receiptTitle(entry.item, t)}
                          </Text>
                          {entry.item.operation === "set_agent_mcp" ? (
                            <McpChangeLines receipt={entry.item} />
                          ) : null}
                          <Text as="span" variant="meta">
                            {t("agent.settingsHistory.accessKept")}
                          </Text>
                        </div>
                      </TableCell>
                      <TableCell variant="actions">{null}</TableCell>
                    </TableRow>
                  );
                }
                const item = entry.item;
                const active = item.id === detail.agent.active_settings_id;
                // `??`: an API from before the label omits it mid-rollout.
                const name = formatSettingLabel(
                  item.label ?? item.created_at,
                  locale,
                  labels,
                );
                const label = t("agent.settingsLabel", {
                  settings: name,
                  connection: item.connection_id,
                });
                const by = nameOf(item.created_by);
                // Against the settings listed before it, not a hidden save.
                const previous = previousSettings(used, item);
                const when = (
                  <span className="flex flex-wrap items-center gap-2 tabular-nums">
                    {name}
                    {active ? (
                      <Badge>{t("agent.settingsHistory.active")}</Badge>
                    ) : null}
                  </span>
                );
                return (
                  <TableRow
                    key={item.id}
                    data-active={active}
                    className={PHONE_ROW}
                  >
                    <TableCell className={WHEN_CELL}>{when}</TableCell>
                    {madeBy(by, item.created_by)}
                    <TableCell keepOnPhone className={WRAPPED_CELL}>
                      <div className="flex min-w-0 flex-col gap-[var(--werft-row-line-gap)]">
                        <SettingsChangesSummary
                          settings={item}
                          previous={previous}
                          changes={
                            previous
                              ? settingsChanges(previous, item, cardOf)
                              : []
                          }
                          by={by}
                        />
                        <InstructionsNote settings={item} />
                      </div>
                    </TableCell>
                    <TableCell
                      variant="actions"
                      keepOnPhone
                      className="as-rows:order-first"
                    >
                      {active || !manages ? null : (
                        <RowAction
                          disabled={activating !== undefined}
                          busy={
                            activating === item.id &&
                            t("agent.settingsHistory.rollingBack")
                          }
                          aria-label={t("agent.settingsHistory.rollbackFor", {
                            settings: label,
                          })}
                          onClick={() => setConfirming(item)}
                        >
                          {t("agent.settingsHistory.rollback")}
                        </RowAction>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {older.isError ? (
        <MoreFailure
          error={older.error}
          busy={older.isFetching}
          onRetry={() => void older.refetch()}
        />
      ) : null}
      <RollbackConfirm
        settings={confirming}
        changes={
          confirming && current
            ? rollbackChanges(current, confirming, cardOf)
            : []
        }
        labels={labels}
        onClose={() => setConfirming(null)}
        onActivate={onActivate}
      />
    </SettingsSection>
  );
}

/** The question a rollback asks first. Null `settings` keeps it closed. */
function RollbackConfirm({
  settings,
  changes,
  labels,
  onClose,
  onActivate,
}: {
  readonly settings: SavedSettings | null;
  /** What going back changes against the settings in use. */
  readonly changes: readonly SettingsChange[];
  readonly labels: readonly string[];
  readonly onClose: () => void;
  readonly onActivate: (settings: SavedSettings) => void;
}) {
  const { t, locale } = useI18n();
  const name = formatSettingLabel(settings?.label ?? "", locale, labels);
  return (
    <ConfirmDialog
      open={settings !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("agent.rollback.title", { settings: name })}
      consequence={
        <span className="flex flex-col gap-2">
          <span>{t("agent.rollback.content")}</span>
          <span>{t("agent.rollback.settingsKept")}</span>
          <span>{t("agent.rollback.mayRefuse")}</span>
        </span>
      }
      confirmLabel={t("agent.settingsHistory.rollback")}
      cancelLabel={t("common.cancel")}
      onConfirm={() => {
        if (settings) onActivate(settings);
        onClose();
      }}
    >
      {changes.length > 0 ? (
        <div className="max-h-[40vh] overflow-y-auto">
          <SettingsChangeList
            changes={changes}
            beforeLabel={t("agent.settingsHistory.active")}
            afterLabel={name}
          />
        </div>
      ) : null}
    </ConfirmDialog>
  );
}
