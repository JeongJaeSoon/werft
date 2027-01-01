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
import { takesNumber, useWerft, VALUES } from "@werft-ai/react";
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
  RefusalNote,
  SettingInput,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
} from "@werft-ai/ui";
import { useEffect, useId, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useRole, useWithheldReason } from "../auth/guard.tsx";
import { API_KEY_APPLY_GRACE_DAYS } from "../auth/limits.ts";
import { focusLeftBehind, focusOrReason } from "../components/focus.ts";
import {
  PasswordLinkDoc,
  useIdentityProof,
} from "../components/identity-proof.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { Action } from "../components/setting-action.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { useNumberText, useRangeText } from "./limit-row.tsx";
import {
  CreatePasswordDialog,
  usePasswordCreated,
} from "./password-create.tsx";
import { sectionTarget } from "./section-target.ts";
import { FormDialog } from "./settings-entries.tsx";
import { SECTIONS } from "./workspace-settings.tsx";

const PERMISSION = "installation.settings.manage";

export const loginSettingsKey = (client: ApiClient) =>
  scopedKey(client, "login-settings");

export const credentialLifetimesKey = (client: ApiClient) =>
  scopedKey(client, "credential-lifetimes");

/** The installation's maximum lifetimes; only an owner may read them. */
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
): string {
  const reason = reasonCode(error);
  if (error.code === "REVISION_CONFLICT") {
    if (reason === "no_provider")
      return t("loginProviders.access.reason.noProvider");
    if (reason === "no_password")
      return t("loginProviders.access.reason.unready");
  }
  return refusalText(t, error, "login_method.manage", role);
}

type Editing = "close" | "open" | null;
/** The one thing the server lets this page change. */
type Change = { readonly password_login: "on" | "emergency_only" };

/**
 * Who may sign in with a password, and whether the primary owner, who
 * always may, is ready to.
 * What the server would refuse for a reason the page can see is withheld
 * with that reason; the rest it refuses in the dialog.
 */
export function PasswordLoginSettings() {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const withheld = useWithheldReason("login_method.manage");
  const read = useQuery(loginSettingsQuery(client));
  // Who may close it is the primary owner, so a missing password is their own.
  const makesPassword =
    withheld === undefined &&
    read.data?.settings.emergency_login.ready === false;
  const proof = useIdentityProof(makesPassword);
  const byLink = makesPassword && proof.needsPassword;
  // Back from making the password that closing asks for, it goes on closing.
  const { came: created, forget: forgetCreated } = usePasswordCreated();
  const [editing, setEditing] = useState<Editing>(created ? "close" : null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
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
      forgetCreated();
      const closed = body.password_login === "emergency_only";
      focusTo.current = closed ? "open" : "close";
      setOutcome({
        kind: "notice",
        text: closed
          ? t("loginProviders.access.done.closed", {
              count: answer.sessions_revoked,
            })
          : t("loginProviders.access.done.opened"),
      });
    },
    onError: (error) => setDialogError(refusal(t, error, role)),
    // A refusal is often news: a provider went off, a password was removed.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: loginSettingsKey(client) }),
  });

  const open = (next: Editing) => {
    setDialogError(null);
    if (next === null) forgetCreated();
    else setOutcome(null);
    setEditing(next);
  };

  if (read.isPending)
    return <Skeleton width="40%" label={t("status.loading.title")} />;
  if (read.isError)
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );

  const { settings } = read.data;
  const { ready } = settings.emergency_login;
  const closed = settings.password_login === "emergency_only";
  const closeReason =
    settings.enabled_providers === 0
      ? t("loginProviders.access.reason.noProvider")
      : byLink
        ? t("loginProviders.access.reason.unready")
        : undefined;
  const failure = <RefusalNote>{dialogError}</RefusalNote>;
  return (
    <div className={SECTIONS}>
      <OutcomeLine outcome={outcome} live />
      <SettingsSection
        {...sectionTarget("password")}
        title={t("loginProviders.access.title")}
        description={t("loginProviders.access.description")}
        rows={
          <>
            <SettingRow
              id="password_login"
              title={t("setting.password_login.name")}
              status={t(
                `loginProviders.access.state.${settings.password_login}`,
              )}
              opensAll
              actions={
                // Opening loses nothing, so it stays out of the danger zone.
                closed ? (
                  <Action
                    label={t("loginProviders.access.open")}
                    name={t("loginProviders.access.open.name")}
                    reason={withheld}
                    busy={change.isPending}
                    buttonRef={openRef}
                    onClick={() => open("open")}
                  />
                ) : null
              }
            />
            <SettingRow
              title={t("loginProviders.emergency.title")}
              description={t(
                ready
                  ? "loginProviders.emergency.ready"
                  : "loginProviders.emergency.missing",
              )}
              status={
                <StatusText status={ready ? "done" : "wait"}>
                  {t(
                    ready
                      ? "loginProviders.emergency.state.ready"
                      : "loginProviders.emergency.state.missing",
                  )}
                </StatusText>
              }
            />
          </>
        }
      />
      <DangerZone {...sectionTarget("danger")} title={t("workspace.danger")}>
        <DangerZoneRow
          title={t("loginProviders.access.close.name")}
          description={
            byLink && !closed ? (
              <>
                {t("loginProviders.access.linkFirst")} <PasswordLinkDoc />
              </>
            ) : (
              t("loginProviders.access.closeDescription")
            )
          }
          actionLabel={t("loginProviders.access.close")}
          disabled={change.isPending || proof.methods.isLoading}
          reason={
            withheld ??
            (closed ? t("loginProviders.access.closedReason") : closeReason)
          }
          actionRef={closeRef}
          onAction={() => open("close")}
        />
      </DangerZone>
      <CreatePasswordDialog
        open={editing === "close" && !ready && !byLink}
        onClose={() => open(null)}
        opener={closeRef.current}
        place="login-settings"
        title={t("loginProviders.access.closeTitle")}
        description={t("loginProviders.access.createFirst")}
        refused={created?.refused}
        onRefused={() => void read.refetch()}
      />
      <ConfirmDialog
        open={editing === "close" && ready}
        onOpenChange={(next) => open(next ? "close" : null)}
        title={t("loginProviders.access.closeTitle")}
        consequence={t("loginProviders.access.closeConsequence")}
        confirmLabel={t("loginProviders.access.close")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={change.isPending}
        onConfirm={() => change.mutate({ password_login: "emergency_only" })}
      >
        {failure}
        {created && !created.refused ? (
          <Alert role="status">
            <AlertDescription>{t("loginMethods.create.done")}</AlertDescription>
          </Alert>
        ) : null}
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
    </div>
  );
}

const LIFETIME_KINDS = [
  "web_session_max_days",
  "personal_key_max_days",
  "agent_key_max_days",
] as const;
type LifetimeKind = (typeof LIFETIME_KINDS)[number];

/**
 * How long a sign-in and each kind of API key may live at most, and the
 * apply that gives the keys with no expiry one. Shown to an owner, next to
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
  const numberText = useNumberText();
  const rangeText = useRangeText();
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
  const kindName = (kind: LifetimeKind) => t(`setting.${kind}.name`);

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
  const failure = <RefusalNote>{dialogError}</RefusalNote>;
  const kind = editing !== null && editing !== "apply" ? editing : null;
  const counts = preview.data;
  const moving = (counts?.personal?.count ?? 0) + (counts?.agent?.count ?? 0);
  const graceEnd = new Date(
    Date.now() + API_KEY_APPLY_GRACE_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const waiting = (which: CredentialLifetimeApplyPreview["personal"]) =>
    which === null
      ? { description: t("credentialLifetimes.apply.skipped") }
      : {
          status:
            which.count === 0
              ? t("credentialLifetimes.apply.countNone")
              : which.last_used_at === null
                ? t("credentialLifetimes.apply.countNeverUsed", {
                    count: which.count,
                  })
                : t("credentialLifetimes.apply.count", {
                    count: which.count,
                    at: formatTimestamp(which.last_used_at, locale),
                  }),
        };

  return (
    <div className={SECTIONS}>
      <OutcomeLine outcome={outcome} live />
      <SettingsSection
        {...sectionTarget("lifetimes")}
        title={t("credentialLifetimes.title")}
        description={t("credentialLifetimes.description")}
        rows={LIFETIME_KINDS.map((each) => {
          const days = lifetimes[each];
          return (
            <SettingRow
              key={each}
              id={each}
              title={kindName(each)}
              status={
                days === null ? (
                  <Badge variant="amber" data-no-maximum="true">
                    {t("credentialLifetimes.noMaximum")}
                  </Badge>
                ) : (
                  numberText(VALUES[each], days)
                )
              }
              actions={
                <Action
                  label={t("credentialLifetimes.change")}
                  name={t("credentialLifetimes.change.name", {
                    kind: kindName(each),
                  })}
                  busy={change.isPending}
                  onClick={({ currentTarget }) =>
                    open(each, currentTarget, days)
                  }
                />
              }
            />
          );
        })}
      />
      <SettingsSection
        {...sectionTarget("existing")}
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
                {...waiting(counts.personal)}
              />
              <SettingRow
                title={kindName("agent_key_max_days")}
                {...waiting(counts.agent)}
              />
              <SettingRow
                title={t("credentialLifetimes.apply.action.name")}
                actions={
                  <Action
                    label={t("credentialLifetimes.apply.action")}
                    name={`${t("credentialLifetimes.apply.action.name")} ${t("credentialLifetimes.apply.action")}`}
                    reason={
                      moving === 0
                        ? t("credentialLifetimes.apply.reason.none")
                        : undefined
                    }
                    busy={apply.isPending}
                    buttonRef={applyRef}
                    onClick={({ currentTarget }) =>
                      open("apply", currentTarget)
                    }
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
          const days = noMaximum ? null : Number(form.get("days"));
          const takes = days === null || takesNumber(VALUES[kind], days);
          setDialogError(takes ? null : rangeText(VALUES[kind]));
          if (takes) change.mutate({ kind, days });
        }}
      >
        {noMaximum || kind === null ? null : (
          <Field>
            <FieldLabel htmlFor={daysId}>
              {t("credentialLifetimes.field.days")}
            </FieldLabel>
            <SettingInput
              kind="number"
              key={kind}
              id={daysId}
              name="days"
              unit={t("limits.unit.day", { value: "" }).trim()}
              required
              defaultValue={lifetimes[kind] ?? VALUES[kind].max}
            />
            <FieldDescription>{rangeText(VALUES[kind])}</FieldDescription>
          </Field>
        )}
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
        {noMaximum ? (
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
