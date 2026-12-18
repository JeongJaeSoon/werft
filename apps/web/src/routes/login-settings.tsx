import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ApplyCredentialLifetimesResponse,
  CredentialLifetimeApplyPreview,
  CredentialLifetimesResponse,
  LoginSettingsResponse,
  UpdateCredentialLifetimesResponse,
  UpdateLoginSettingsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Checkbox,
  ConfirmDialog,
  DangerZone,
  DangerZoneRow,
  Field,
  FieldDescription,
  FieldLabel,
  formatTimestamp,
  Input,
  NativeSelect,
  NativeSelectOption,
  SettingRow,
  SettingsSection,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import {
  API_KEY_APPLY_GRACE_DAYS,
  CREDENTIAL_LIFETIME_DAYS,
} from "../auth/limits.ts";
import { focusLeftBehind, focusOrReason } from "../components/focus.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { Action } from "../components/setting-action.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { FormDialog } from "./settings-entries.tsx";

const PERMISSION = "installation.settings.manage";

export const loginSettingsKey = (client: ApiClient) =>
  scopedKey(client, "login-settings");

export const credentialLifetimesKey = (client: ApiClient) =>
  scopedKey(client, "credential-lifetimes");

/** The installation's maximum lifetimes; only an admin may read them. */
export function credentialLifetimesQuery(client: ApiClient, enabled = true) {
  return queryOptions({
    queryKey: credentialLifetimesKey(client),
    queryFn: () =>
      unwrap(
        client.GET("/v1/credential-lifetimes"),
      ) as Promise<CredentialLifetimesResponse>,
    enabled,
    retry: false,
  });
}

const keysWithoutExpiryKey = (client: ApiClient) =>
  scopedKey(client, "credential-lifetimes", "existing-keys");

export function loginSettingsQuery(client: ApiClient, enabled = true) {
  return queryOptions({
    queryKey: loginSettingsKey(client),
    queryFn: () =>
      unwrap(
        client.GET("/v1/login-settings"),
      ) as Promise<LoginSettingsResponse>,
    enabled,
    retry: false,
  });
}

/** The words for a refused change: the server's reason first. */
function refusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
  closing: boolean,
): string {
  const reason = reasonCode(error);
  if (error.code === "REVISION_CONFLICT") {
    if (reason === "no_provider")
      return t("loginProviders.access.reason.noProvider");
    // Named when the page was read, or the button would have said so.
    if (reason === "no_emergency_admin")
      return t("loginProviders.access.reason.lapsed");
    if (reason === "locks_out_actor")
      return t(
        closing
          ? "loginProviders.access.reason.locksOut"
          : "loginProviders.access.error.locksOut",
      );
    if (reason === "not_eligible")
      return t("loginProviders.emergency.error.notEligible");
  }
  return refusalText(t, error, PERMISSION, role);
}

type Editing = "close" | "open" | "admin" | null;
/** One change a request, as the server takes them. */
type Change =
  | { readonly password_login: "on" | "emergency_only" }
  | { readonly emergency_admin_user_id: string };

/**
 * Who may sign in with a password, and the emergency admin who always may.
 * What the server would refuse for a reason the page can see is withheld
 * with that reason; the rest it refuses in the dialog.
 */
export function PasswordLoginSettings() {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const me = useMe();
  const read = useQuery(loginSettingsQuery(client));
  const [editing, setEditing] = useState<Editing>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const lockedOutId = useId();
  const readCount = () =>
    queryClient.getQueryState(loginSettingsKey(client))?.dataUpdateCount ?? 0;
  // How many reads had answered when the server last refused.
  const [refusedAtRead, setRefusedAtRead] = useState(0);
  // Closing and opening are apart: "Open" in the row above, "Close" in the
  // danger zone. The button pressed is withheld or gone once the read
  // answers, so the keyboard goes on to the other one, once: a later read
  // that lifts a reason does not pull it there.
  const openRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const focusTo = useRef<"open" | "close" | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tried once each read answers
  useEffect(() => {
    const to = focusTo.current;
    if (to === null) return;
    focusTo.current = null;
    // The confirm dialog may still be on its way out when the read answers.
    if (!focusLeftBehind(true)) return;
    focusOrReason((to === "open" ? openRef : closeRef).current);
  }, [read.dataUpdatedAt]);

  const change = useMutation<UpdateLoginSettingsResponse, ApiError, Change>({
    mutationFn: (body) => unwrap(client.PATCH("/v1/login-settings", { body })),
    onSuccess: (answer, body) => {
      setEditing(null);
      if ("password_login" in body)
        focusTo.current =
          body.password_login === "emergency_only" ? "open" : "close";
      setOutcome({
        kind: "notice",
        text: !("password_login" in body)
          ? t("loginProviders.emergency.done", {
              name: answer.settings.emergency_admin?.display_name ?? "",
            })
          : body.password_login === "emergency_only"
            ? t("loginProviders.access.done.closed", {
                count: answer.sessions_revoked,
              })
            : t("loginProviders.access.done.opened"),
      });
    },
    onError: (error, body) => {
      setRefusedAtRead(readCount());
      setDialogError(
        refusal(
          t,
          error,
          role,
          "password_login" in body && body.password_login === "emergency_only",
        ),
      );
    },
    // A refusal is often news: a provider went off, another owner was named.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: loginSettingsKey(client) }),
  });

  const open = (next: Editing, button?: HTMLElement) => {
    setDialogError(null);
    if (next !== null) setOutcome(null);
    if (button) setOpener(button);
    setEditing(next);
  };

  if (read.isPending)
    return <Skeleton width="40%" label={t("status.loading.title")} />;
  if (read.isError)
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );

  const { settings, emergency_admin_candidates: candidates } = read.data;
  const admin = settings.emergency_admin;
  const closed = settings.password_login === "emergency_only";
  const actionLabels = [
    t("loginProviders.access.open"),
    t("loginProviders.emergency.change"),
  ];
  const others = candidates.filter((other) => other.user_id !== admin?.user_id);
  const closeReason =
    settings.enabled_providers === 0
      ? t("loginProviders.access.reason.noProvider")
      : admin === null
        ? t("loginProviders.access.reason.noAdmin")
        : admin.eligible
          ? undefined
          : t("loginProviders.access.reason.lapsed");
  const failure = dialogError ? (
    <Alert variant="red" role="alert">
      <AlertDescription>{dialogError}</AlertDescription>
    </Alert>
  ) : null;
  // The server's rule: the emergency admin keeps a password; anyone else
  // closing passwords needs a provider account to come back with.
  const lockedOutText = t("loginProviders.access.reason.locksOut");
  // A refusal holds until the read that follows it answers for itself: a
  // provider account linked, or the caller named, since then lifts it.
  const refusedLockedOut = dialogError === lockedOutText;
  // Read so a read that changed nothing still renders anew.
  void read.dataUpdatedAt;
  const refusalOutdated = refusedLockedOut && readCount() > refusedAtRead;
  const lockedOut =
    (refusedLockedOut && !refusalOutdated) ||
    (admin?.user_id !== me?.user?.id && !read.data.caller_has_provider_account);
  const closeNotice = lockedOut ? (
    <Alert
      variant="red"
      id={lockedOutId}
      role={refusedLockedOut ? "alert" : undefined}
    >
      <AlertDescription>{lockedOutText}</AlertDescription>
    </Alert>
  ) : refusalOutdated ? null : (
    failure
  );

  return (
    <div className="flex flex-col gap-[var(--werft-space-block)]">
      <OutcomeLine outcome={outcome} live />
      <SettingsSection
        title={t("loginProviders.access.title")}
        description={t("loginProviders.access.description")}
        rows={
          <>
            <SettingRow
              title={t("loginProviders.access.state")}
              meta={t(`loginProviders.access.state.${settings.password_login}`)}
              actions={
                // Opening loses nothing, so it stays out of the danger zone.
                closed ? (
                  <Action
                    label={t("loginProviders.access.open")}
                    name={t("loginProviders.access.open.name")}
                    busy={change.isPending}
                    alike={actionLabels}
                    buttonRef={openRef}
                    onClick={(button) => open("open", button)}
                  />
                ) : null
              }
            />
            <SettingRow
              title={t("loginProviders.emergency.title")}
              meta={
                admin ? (
                  <>
                    <span title={admin.email}>{admin.display_name}</span>
                    {admin.eligible ? null : (
                      <>
                        {" "}
                        <Badge variant="amber">
                          {t("loginProviders.emergency.lapsed")}
                        </Badge>
                      </>
                    )}
                  </>
                ) : (
                  t("loginProviders.emergency.none")
                )
              }
              actions={
                <Action
                  label={t("loginProviders.emergency.change")}
                  name={t("loginProviders.emergency.change.name")}
                  reason={
                    others.length === 0
                      ? t("loginProviders.emergency.reason.noCandidate")
                      : undefined
                  }
                  busy={change.isPending}
                  alike={actionLabels}
                  onClick={(button) => open("admin", button)}
                />
              }
            />
          </>
        }
      />
      {/* Sections here sit a block apart; the danger zone sits a section apart. */}
      <DangerZone
        title={t("workspace.danger")}
        className="mt-[calc(var(--werft-space-section)-var(--werft-space-block))]"
      >
        <DangerZoneRow
          title={t("loginProviders.access.close.name")}
          description={t("loginProviders.access.closeDescription")}
          actionLabel={t("loginProviders.access.close")}
          disabled={change.isPending}
          reason={
            closed ? t("loginProviders.access.closedReason") : closeReason
          }
          actionRef={closeRef}
          onAction={() => open("close")}
        />
      </DangerZone>
      <ConfirmDialog
        open={editing === "close"}
        onOpenChange={(next) => open(next ? "close" : null)}
        title={t("loginProviders.access.closeTitle")}
        consequence={
          admin?.user_id === me?.user?.id
            ? t("loginProviders.access.closeConsequence.self")
            : t("loginProviders.access.closeConsequence.other", {
                name: admin?.display_name ?? "",
              })
        }
        confirmLabel={t("loginProviders.access.close")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={change.isPending}
        confirmDisabled={lockedOut}
        confirmDescribedBy={lockedOut ? lockedOutId : undefined}
        onConfirm={() => change.mutate({ password_login: "emergency_only" })}
      >
        {closeNotice}
      </ConfirmDialog>
      <ConfirmDialog
        open={editing === "open"}
        onOpenChange={(next) => open(next ? "open" : null)}
        title={t("loginProviders.access.openTitle")}
        consequence={t("loginProviders.access.openConsequence")}
        confirmLabel={t("loginProviders.access.open")}
        cancelLabel={t("common.cancel")}
        busy={change.isPending}
        onConfirm={() => change.mutate({ password_login: "on" })}
      >
        {failure}
      </ConfirmDialog>
      <FormDialog
        open={editing === "admin"}
        onOpenChange={(next) => open(next ? "admin" : null)}
        opener={opener}
        pending={change.isPending}
        title={t("loginProviders.emergency.change.name")}
        description={
          closed
            ? `${t("loginProviders.emergency.changeDescription")} ${t("loginProviders.emergency.changeClosed")}`
            : t("loginProviders.emergency.changeDescription")
        }
        error={dialogError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => {
          setDialogError(null);
          change.mutate({
            emergency_admin_user_id: String(form.get("user_id")),
          });
        }}
      >
        <Field>
          <FieldLabel>{t("loginProviders.emergency.field")}</FieldLabel>
          <NativeSelect name="user_id" required>
            {others.map((other) => (
              <NativeSelectOption key={other.user_id} value={other.user_id}>
                {other.display_name} ({other.email})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      </FormDialog>
    </div>
  );
}

const LIFETIME_KINDS = [
  "web_session_max_days",
  "personal_key_max_days",
  "agent_key_max_days",
  "operator_key_max_days",
  "org_admin_key_max_days",
] as const;
type LifetimeKind = (typeof LIFETIME_KINDS)[number];

const KIND_NAME = {
  web_session_max_days: "credentialLifetimes.kind.web_session_max_days",
  personal_key_max_days: "credentialLifetimes.kind.personal_key_max_days",
  agent_key_max_days: "credentialLifetimes.kind.agent_key_max_days",
  operator_key_max_days: "credentialLifetimes.kind.operator_key_max_days",
  org_admin_key_max_days: "credentialLifetimes.kind.org_admin_key_max_days",
} as const satisfies Record<LifetimeKind, MessageKey>;

/** The key that calls the admin API on no person's behalf always ends. */
const ALWAYS_ENDS: LifetimeKind = "org_admin_key_max_days";

/**
 * How long a sign-in and each kind of API key may live at most, and the
 * apply that gives the keys with no expiry one. Shown to an admin, next to
 * the password switch.
 */
export function CredentialLifetimeSettings() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const read = useQuery(credentialLifetimesQuery(client));
  const preview = useQuery(
    queryOptions({
      queryKey: keysWithoutExpiryKey(client),
      queryFn: () =>
        unwrap(
          client.GET("/v1/credential-lifetimes/existing-keys"),
        ) as Promise<CredentialLifetimeApplyPreview>,
      retry: false,
    }),
  );
  const [editing, setEditing] = useState<LifetimeKind | "apply" | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [noMaximum, setNoMaximum] = useState(false);
  const daysId = useId();
  const noMaximumId = useId();
  // After an apply the preview reads again and the button is usually
  // withheld; the keyboard goes to it or its reason, once.
  const applyRef = useRef<HTMLButtonElement>(null);
  const focusApply = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tried once each read answers
  useEffect(() => {
    if (!focusApply.current) return;
    focusApply.current = false;
    if (!focusLeftBehind(true)) return;
    focusOrReason(applyRef.current);
  }, [preview.dataUpdatedAt]);

  const settled = () =>
    queryClient.invalidateQueries({ queryKey: credentialLifetimesKey(client) });
  const kindName = (kind: LifetimeKind) => t(KIND_NAME[kind]);

  const change = useMutation<
    UpdateCredentialLifetimesResponse,
    ApiError,
    { readonly kind: LifetimeKind; readonly days: number | null }
  >({
    mutationFn: ({ kind, days }) =>
      unwrap(
        client.PATCH("/v1/credential-lifetimes", { body: { [kind]: days } }),
      ),
    onSuccess: (_answer, { kind }) => {
      setEditing(null);
      setOutcome({
        kind: "notice",
        text: t("credentialLifetimes.saved", { kind: kindName(kind) }),
      });
    },
    onError: (error) => setDialogError(refusalText(t, error, PERMISSION, role)),
    onSettled: settled,
  });

  const apply = useMutation<ApplyCredentialLifetimesResponse, ApiError>({
    mutationFn: () =>
      unwrap(client.POST("/v1/credential-lifetimes/existing-keys/apply")),
    onSuccess: (answer) => {
      setEditing(null);
      focusApply.current = true;
      setOutcome({
        kind: "notice",
        text: t("credentialLifetimes.apply.done", {
          count: answer.personal + answer.agent,
          at: formatTimestamp(answer.expires_at, locale),
        }),
      });
    },
    onError: (error) => setDialogError(refusalText(t, error, PERMISSION, role)),
    onSettled: settled,
  });

  const open = (
    next: LifetimeKind | "apply" | null,
    button?: HTMLElement,
    current?: number | null,
  ) => {
    setDialogError(null);
    if (next !== null) setOutcome(null);
    if (button) setOpener(button);
    if (current !== undefined) setNoMaximum(current === null);
    setEditing(next);
  };

  if (read.isPending)
    return <Skeleton width="40%" label={t("status.loading.title")} />;
  if (read.isError)
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );

  const { lifetimes } = read.data;
  const failure = dialogError ? (
    <Alert variant="red" role="alert">
      <AlertDescription>{dialogError}</AlertDescription>
    </Alert>
  ) : null;
  const kind = editing !== null && editing !== "apply" ? editing : null;
  const counts = preview.data;
  const moving = (counts?.personal?.count ?? 0) + (counts?.agent?.count ?? 0);
  const graceEnd = new Date(
    Date.now() + API_KEY_APPLY_GRACE_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const waiting = (
    which: CredentialLifetimeApplyPreview["personal"],
  ): ReactNode =>
    which === null
      ? t("credentialLifetimes.apply.skipped")
      : which.count === 0
        ? t("credentialLifetimes.apply.countNone")
        : which.last_used_at === null
          ? t("credentialLifetimes.apply.countNeverUsed", {
              count: which.count,
            })
          : t("credentialLifetimes.apply.count", {
              count: which.count,
              at: formatTimestamp(which.last_used_at, locale),
            });

  return (
    <div className="flex flex-col gap-[var(--werft-space-block)]">
      <OutcomeLine outcome={outcome} live />
      <SettingsSection
        title={t("credentialLifetimes.title")}
        description={t("credentialLifetimes.description")}
        rows={LIFETIME_KINDS.map((each) => {
          const days = lifetimes[each];
          return (
            <SettingRow
              key={each}
              title={kindName(each)}
              data-lifetime={each}
              meta={
                days === null ? (
                  <Badge variant="amber" data-no-maximum="true">
                    {t("credentialLifetimes.noMaximum")}
                  </Badge>
                ) : (
                  t("credentialLifetimes.days", { days })
                )
              }
              actions={
                <Action
                  label={t("credentialLifetimes.change")}
                  name={t("credentialLifetimes.change.name", {
                    kind: kindName(each),
                  })}
                  busy={change.isPending}
                  onClick={(button) => open(each, button, days)}
                />
              }
            />
          );
        })}
      />
      <SettingsSection
        title={t("credentialLifetimes.apply.title")}
        description={t("credentialLifetimes.apply.description", {
          days: API_KEY_APPLY_GRACE_DAYS,
        })}
        rows={
          preview.isError ? (
            <LoadFailure
              error={preview.error}
              onRetry={() => void preview.refetch()}
            />
          ) : counts === undefined ? (
            <Skeleton width="40%" label={t("status.loading.title")} />
          ) : (
            <>
              <SettingRow
                title={kindName("personal_key_max_days")}
                meta={waiting(counts.personal)}
              />
              <SettingRow
                title={kindName("agent_key_max_days")}
                meta={waiting(counts.agent)}
              />
              <SettingRow
                title={t("credentialLifetimes.apply.operator")}
                description={t("credentialLifetimes.apply.operatorHint")}
                meta={t("credentialLifetimes.apply.operatorCount", {
                  count: counts.operator_without_expiry,
                })}
              />
              <SettingRow
                title={t("credentialLifetimes.apply.action.name")}
                actions={
                  <Action
                    label={t("credentialLifetimes.apply.action")}
                    name={t("credentialLifetimes.apply.action.name")}
                    reason={
                      moving === 0
                        ? t("credentialLifetimes.apply.reason.none")
                        : undefined
                    }
                    busy={apply.isPending}
                    buttonRef={applyRef}
                    onClick={(button) => open("apply", button)}
                  />
                }
              />
            </>
          )
        }
      />
      <ConfirmDialog
        open={editing === "apply"}
        onOpenChange={(next) => open(next ? "apply" : null)}
        title={t("credentialLifetimes.apply.confirmTitle")}
        consequence={t("credentialLifetimes.apply.consequence", {
          count: moving,
          at: formatTimestamp(graceEnd, locale),
        })}
        confirmLabel={t("credentialLifetimes.apply.action")}
        cancelLabel={t("common.cancel")}
        busy={apply.isPending}
        onConfirm={() => apply.mutate()}
      >
        {failure}
      </ConfirmDialog>
      <FormDialog
        open={kind !== null}
        onOpenChange={(next) => {
          if (!next) open(null);
        }}
        opener={opener}
        pending={change.isPending}
        title={
          kind
            ? t("credentialLifetimes.change.name", { kind: kindName(kind) })
            : ""
        }
        description={t(
          kind === "web_session_max_days"
            ? "credentialLifetimes.changeDescription.session"
            : "credentialLifetimes.changeDescription.key",
        )}
        error={dialogError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => {
          if (kind === null) return;
          setDialogError(null);
          change.mutate({
            kind,
            days: noMaximum ? null : Number(form.get("days")),
          });
        }}
      >
        {noMaximum ? null : (
          <Field>
            <FieldLabel htmlFor={daysId}>
              {t("credentialLifetimes.field.days")}
            </FieldLabel>
            <Input
              key={kind ?? "none"}
              id={daysId}
              name="days"
              type="number"
              inputMode="numeric"
              min={CREDENTIAL_LIFETIME_DAYS.min}
              max={CREDENTIAL_LIFETIME_DAYS.max}
              step={1}
              required
              defaultValue={
                kind === null
                  ? ""
                  : `${lifetimes[kind] ?? CREDENTIAL_LIFETIME_DAYS.max}`
              }
            />
            <FieldDescription>
              {t("credentialLifetimes.field.daysHint", {
                min: CREDENTIAL_LIFETIME_DAYS.min,
                max: CREDENTIAL_LIFETIME_DAYS.max,
              })}
            </FieldDescription>
          </Field>
        )}
        {kind === ALWAYS_ENDS ? (
          <Text variant="meta">
            {t("credentialLifetimes.field.alwaysEnds")}
          </Text>
        ) : (
          <Field orientation="horizontal">
            <Checkbox
              id={noMaximumId}
              checked={noMaximum}
              onCheckedChange={(on) => setNoMaximum(on === true)}
            />
            <FieldLabel htmlFor={noMaximumId} className="font-normal">
              {t("credentialLifetimes.noMaximum")}
            </FieldLabel>
          </Field>
        )}
        {noMaximum && kind !== ALWAYS_ENDS ? (
          <Alert variant="amber">
            <AlertDescription>
              {t(
                kind === "web_session_max_days"
                  ? "credentialLifetimes.noMaximumWarning.session"
                  : "credentialLifetimes.noMaximumWarning.key",
              )}
            </AlertDescription>
          </Alert>
        ) : null}
      </FormDialog>
    </div>
  );
}
