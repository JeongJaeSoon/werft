import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AuditRetentionRequest,
  PersonalMcpReviewResponse,
  SlackGuestRequest,
  WebFetchPreflightResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  buttonVariants,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Page,
  SecretField,
  SettingRow,
  SettingsSection,
  Switch,
  Text,
} from "@werft-ai/ui";
import { Lock } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { queryKeys } from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { ReasonButton } from "../auth/reason-button.tsx";
import { DiskQuotaNotice } from "../components/installation-notices.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./integration-sections.tsx";
import { MemoryCeilingSetting } from "./workspace-memory-ceiling.tsx";

// The server's bounds; the web takes contracts as types only, so a test
// keeps these equal to the contract's values.
export const AUDIT_RETENTION_MIN_DAYS = 30;
export const AUDIT_RETENTION_MAX_DAYS = 3650;

// GitHub-style settings: one column of sections, each a title over a rule,
// labels above their fields and help under them.
export const SECTIONS =
  "flex flex-col gap-[var(--werft-space-section)] [--werft-stack-gap:var(--werft-space-section)] md:gap-[var(--werft-space-settings-section)] md:[--werft-stack-gap:var(--werft-space-settings-section)]";
const ICON = "size-3.5 shrink-0";
export const SETTINGS_CARD = "flex flex-col gap-4";

export type OnOutcome = (outcome: Outcome | null) => void;

/** Workspace-wide settings an admin opens from the menu. */
export function WorkspaceSettingsScreen() {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  if (!useHasPermission("workspace.manage"))
    return (
      <Page title={t("workspace.general")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return (
    <Page
      title={t("workspace.general")}
      description={t("workspace.description")}
    >
      <div className={SECTIONS}>
        <DiskQuotaNotice />
        <OutcomeLine outcome={outcome} />
        <Basics />
        <WebFetchPreflight onOutcome={setOutcome} />
        <MemoryCeilingSetting onOutcome={setOutcome} />
      </div>
    </Page>
  );
}

export function ReadOnlyMark() {
  const { t } = useI18n();
  return (
    <Text
      as="div"
      variant="meta"
      className="inline-flex shrink-0 items-center gap-1"
    >
      <Lock aria-hidden="true" className={ICON} strokeWidth={1.5} />
      {t("workspace.readOnlyMark")}
    </Text>
  );
}

/**
 * The name and id only read: no API renames a workspace yet.
 * Labels sit above the values and help under them.
 */
function Basics() {
  const { t } = useI18n();
  const workspace = useMe()?.workspace;
  const inputId = useId();
  return (
    <SettingsSection title={t("workspace.basics")} box foot={<ReadOnlyMark />}>
      <Field>
        <FieldLabel htmlFor={inputId}>{t("workspace.name")}</FieldLabel>
        <Input
          id={inputId}
          className="max-w-80"
          value={workspace?.name ?? ""}
          readOnly
        />
        <FieldDescription>
          {t("workspace.nameHint")} {t("workspace.nameFoot")}
        </FieldDescription>
      </Field>
      <Field>
        <p className="m-0 font-medium text-sm leading-snug">
          {t("workspace.id")}
        </p>
        <SecretField
          className="max-w-105"
          value={workspace?.id ?? ""}
          copyLabel={t("apiKeys.copy")}
          copiedMessage={t("workspace.idCopied")}
          copyFailedMessage={t("apiKeys.copyIdFailed")}
        />
        <FieldDescription>{t("workspace.idHint")}</FieldDescription>
      </Field>
    </SettingsSection>
  );
}

/**
 * How long refused and allowed decisions are kept, on the audit log's page.
 * Only an admin changes it; a value outside the server's bounds is refused
 * here, before the request.
 */
export function AuditRetention({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const me = useMe();
  const role = useRole();
  const workspaceId = me?.workspace?.id ?? "";
  const current = me?.workspace?.settings.audit_retention_days;
  // Untouched, the field follows the server's value as it refreshes.
  const [draft, setDraft] = useState<string | null>(null);
  const days = draft ?? (current === undefined ? "" : `${current}`);
  const inputId = useId();
  const reason = useHasPermission("audit_retention.manage")
    ? undefined
    : permissionReason(t, "audit_retention.manage", role);

  const save = useMutation<AuditRetentionRequest, ApiError, number>({
    mutationFn: (value) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/audit-retention", {
          params: { path: { id: workspaceId } },
          body: { audit_retention_days: value },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async ({ audit_retention_days }, sent) => {
      onOutcome({
        kind: "notice",
        text: t("workspace.retentionSaved", { days: audit_retention_days }),
      });
      // Keep anything typed while the save was in flight.
      setDraft((typed) =>
        typed !== null && Number(typed) !== sent ? typed : null,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error, sent) =>
      onOutcome({
        kind: "error",
        text:
          error.code !== "BAD_REQUEST"
            ? refusalText(t, error, "audit_retention.manage", role)
            : sent > AUDIT_RETENTION_MAX_DAYS
              ? t("workspace.retentionCeiling", {
                  max: AUDIT_RETENTION_MAX_DAYS,
                })
              : t("workspace.retentionFloor"),
      }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    const value = Number(days);
    const refusal = !Number.isInteger(value)
      ? t("workspace.retentionWhole")
      : value < AUDIT_RETENTION_MIN_DAYS
        ? t("workspace.retentionFloor")
        : value > AUDIT_RETENTION_MAX_DAYS
          ? t("workspace.retentionCeiling", { max: AUDIT_RETENTION_MAX_DAYS })
          : null;
    if (refusal !== null) {
      onOutcome({ kind: "error", text: refusal });
      return;
    }
    save.mutate(value);
  };

  return (
    <SettingsSection
      title={t("workspace.retention")}
      box
      onSubmit={submit}
      foot={
        <ReasonButton
          type="submit"
          className={buttonVariants({ size: "sm" })}
          reason={reason}
          // aria-disabled, not disabled: a disabled button drops its focus.
          aria-disabled={save.isPending || undefined}
          disabled={days.trim() === ""}
        >
          {t("workspace.save")}
        </ReasonButton>
      }
    >
      <Field>
        <FieldLabel htmlFor={inputId}>
          {t("workspace.retentionDays")}
        </FieldLabel>
        <div className="flex items-center gap-2">
          <Input
            id={inputId}
            className="max-w-50"
            type="number"
            inputMode="numeric"
            step={1}
            min={AUDIT_RETENTION_MIN_DAYS}
            max={AUDIT_RETENTION_MAX_DAYS}
            value={days}
            disabled={reason !== undefined}
            onChange={(event) => setDraft(event.target.value)}
          />
          {/* The label already says the unit; this is for sighted readers. */}
          <Text as="span" variant="sub" aria-hidden="true">
            {t("workspace.retentionUnit")}
          </Text>
        </div>
        <FieldDescription>{t("workspace.retentionHint")}</FieldDescription>
        <FieldDescription>{t("workspace.retentionFoot")}</FieldDescription>
      </Field>
    </SettingsSection>
  );
}

/**
 * Whether the engine checks a WebFetch host with Anthropic first. On by
 * default; admins flip it, and the switch sends the opposite of
 * what the server last said, as the Slack guest switch does.
 */
function WebFetchPreflight({ onOutcome }: { readonly onOutcome: OnOutcome }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const me = useMe();
  const role = useRole();
  const workspaceId = me?.workspace?.id ?? "";
  const enabled = me?.workspace?.settings.web_fetch_preflight ?? false;
  const hintId = useId();
  const reasonId = useId();
  const reason = useHasPermission("workspace.manage")
    ? undefined
    : permissionReason(t, "workspace.manage", role);

  const save = useMutation<WebFetchPreflightResponse, ApiError, boolean>({
    mutationFn: (value) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/web-fetch-preflight", {
          params: { path: { id: workspaceId } },
          body: { web_fetch_preflight: value },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async ({ web_fetch_preflight }) => {
      onOutcome({
        kind: "notice",
        text: t(
          web_fetch_preflight
            ? "workspace.webFetchSavedOn"
            : "workspace.webFetchSavedOff",
        ),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });

  return (
    <SettingsSection
      title={t("workspace.webFetch")}
      description={t("workspace.webFetchHint")}
      descriptionId={hintId}
      rows={
        <SettingRow
          title={t("workspace.webFetchLabel")}
          meta={
            reason === undefined ? null : (
              <Text as="div" variant="meta" id={reasonId}>
                {reason}
              </Text>
            )
          }
          status={
            <Text
              as="div"
              variant="meta"
              aria-hidden="true"
              className="min-w-6 text-right"
            >
              {t(enabled ? "workspace.guestOn" : "workspace.guestOff")}
            </Text>
          }
          control={
            <Switch
              checked={enabled}
              aria-describedby={reason === undefined ? hintId : reasonId}
              aria-disabled={save.isPending || undefined}
              disabled={reason !== undefined || me?.workspace === undefined}
              onCheckedChange={(next) => save.mutate(next)}
            />
          }
        />
      }
    />
  );
}

/**
 * Whether every result a personal MCP connection produced in a channel waits
 * for its owner's review, on the MCP servers' page. Off by default; flipped as
 * the WebFetch switch is.
 */
export function PersonalMcpReview({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const me = useMe();
  const role = useRole();
  const workspaceId = me?.workspace?.id ?? "";
  const enabled = me?.workspace?.settings.personal_mcp_review_all ?? false;
  const hintId = useId();
  const reasonId = useId();
  const reason = useHasPermission("workspace.manage")
    ? undefined
    : permissionReason(t, "workspace.manage", role);

  const save = useMutation<PersonalMcpReviewResponse, ApiError, boolean>({
    mutationFn: (value) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/personal-mcp-review", {
          params: { path: { id: workspaceId } },
          body: { personal_mcp_review_all: value },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async ({ personal_mcp_review_all }) => {
      onOutcome({
        kind: "notice",
        text: t(
          personal_mcp_review_all
            ? "workspace.personalReviewSavedOn"
            : "workspace.personalReviewSavedOff",
        ),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });

  return (
    <SettingsSection
      title={t("workspace.personalReview")}
      description={t("workspace.personalReviewHint")}
      descriptionId={hintId}
      rows={
        <SettingRow
          title={t("workspace.personalReviewLabel")}
          meta={
            reason === undefined ? null : (
              <Text as="div" variant="meta" id={reasonId}>
                {reason}
              </Text>
            )
          }
          status={
            <Text
              as="div"
              variant="meta"
              aria-hidden="true"
              className="min-w-6 text-right"
            >
              {t(enabled ? "workspace.guestOn" : "workspace.guestOff")}
            </Text>
          }
          control={
            <Switch
              checked={enabled}
              aria-describedby={reason === undefined ? hintId : reasonId}
              aria-disabled={save.isPending || undefined}
              disabled={reason !== undefined || me?.workspace === undefined}
              onCheckedChange={(next) => save.mutate(next)}
            />
          }
        />
      }
    />
  );
}

/**
 * Whether Slack guests may call agents. Admins flip it; the switch
 * sends the opposite of what the server last said, so a stale screen cannot
 * undo a change it never saw.
 */
export function SlackGuest({ onOutcome }: { readonly onOutcome: OnOutcome }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const me = useMe();
  const role = useRole();
  const workspaceId = me?.workspace?.id ?? "";
  const enabled = me?.workspace?.settings.slack_guest_enabled ?? false;
  const hintId = useId();
  const reasonId = useId();
  const reason = useHasPermission("workspace.manage")
    ? undefined
    : permissionReason(t, "workspace.manage", role);

  const save = useMutation<SlackGuestRequest, ApiError, boolean>({
    mutationFn: (value) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/slack-guest", {
          params: { path: { id: workspaceId } },
          body: { slack_guest_enabled: value },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async ({ slack_guest_enabled }) => {
      onOutcome({
        kind: "notice",
        text: t(
          slack_guest_enabled
            ? "workspace.guestSavedOn"
            : "workspace.guestSavedOff",
        ),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });

  return (
    <SettingsSection
      {...sectionTarget("slack-guest")}
      title={t("workspace.guest")}
      description={t("workspace.guestHint")}
      descriptionId={hintId}
      rows={
        <SettingRow
          title={t("workspace.guestLabel")}
          meta={
            reason === undefined ? null : (
              <Text as="div" variant="meta" id={reasonId}>
                {reason}
              </Text>
            )
          }
          status={
            // aria-checked already says it; the words are for sighted users.
            // min-w-6: wide enough for the longer of On/Off, so the label
            // does not reflow on a flip.
            <Text
              as="div"
              variant="meta"
              aria-hidden="true"
              className="min-w-6 text-right"
            >
              {t(enabled ? "workspace.guestOn" : "workspace.guestOff")}
            </Text>
          }
          control={
            <Switch
              checked={enabled}
              aria-describedby={reason === undefined ? hintId : reasonId}
              aria-disabled={save.isPending || undefined}
              disabled={reason !== undefined || me?.workspace === undefined}
              onCheckedChange={(next) => save.mutate(next)}
            />
          }
        />
      }
    />
  );
}
