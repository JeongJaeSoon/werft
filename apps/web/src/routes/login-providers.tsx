import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useRouter,
} from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ListLoginProvidersResponse,
  LoginProviderState,
  LoginProviderView,
  SetLoginJoinRequest,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Code,
  ConfirmDialog,
  CopyButton,
  DangerZone,
  DangerZoneRow,
  DisabledReason,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RefusalNote,
  RowLines,
  SettingRow,
  SettingsSection,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
  Link as TextLink,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@werft-ai/ui";
import { CircleAlert, Plus } from "lucide-react";
import {
  Fragment,
  type ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { scopedKey } from "../api/queries.ts";
import {
  refusalText,
  useHasPermission,
  useWithheldReason,
} from "../auth/guard.tsx";
import { LOGIN_DOMAIN_PATTERN, LOGIN_DOMAINS_MAX } from "../auth/limits.ts";
import { focusLeftBehind, focusOrReason } from "../components/focus.ts";
import { GOOGLE_ISSUER } from "../components/identity-proof.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { LockedNote } from "../components/locked-note.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import { Action } from "../components/setting-action.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { isMessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { SectionNavLayout } from "./agent-detail/section-nav.tsx";
import { sectionTarget } from "./integration-sections.tsx";
import {
  AutomaticDeactivation,
  ToConnectOnceDeleted,
  toConnectQuery,
} from "./login-directory.tsx";
import { LoginJoinSettings } from "./login-join.tsx";
import {
  CredentialLifetimeSettings,
  loginSettingsKey,
  loginSettingsQuery,
  PasswordLoginSettings,
} from "./login-settings.tsx";
import { FormDialog, SecretInput } from "./settings-entries.tsx";
import { SECTIONS } from "./workspace-settings.tsx";

const PERMISSION = "installation.settings.manage";
const LIST = "/settings/workspace/login";

const listKey = (client: ApiClient) => scopedKey(client, "login-providers");

export function loginProvidersQuery(client: ApiClient, enabled = true) {
  return queryOptions({
    queryKey: listKey(client),
    queryFn: () =>
      unwrap(
        client.GET("/v1/login-providers"),
      ) as Promise<ListLoginProvidersResponse>,
    enabled,
    retry: false,
  });
}

/** The words for a refused change: the server's reason first. */
function refusal(
  t: Translate,
  error: ApiError,
  role: string | undefined,
  // Starting a test and turning on are refused with the same reason code.
  step: "test" | "other",
): string {
  if (error.code === "BAD_REQUEST") {
    // A message key takes no digit; the one problem code that has one loses it.
    const problem = String(
      (error.details as { problem?: unknown } | null)?.problem,
    ).replace("_s256", "");
    const key = `loginProviders.problem.${problem}`;
    if (isMessageKey(key)) return t(key);
  }
  if (error.code === "ALREADY_EXISTS") return t("loginProviders.error.exists");
  if (error.code === "VERSION_MISMATCH") return t("loginProviders.error.stale");
  const reason = reasonCode(error);
  if (error.code === "REVISION_CONFLICT") {
    if (reason === "provider_enabled") return t("loginProviders.error.enabled");
    if (reason === "last_provider")
      return t("loginProviders.disableReason.last");
    if (reason === "not_tested")
      return t(
        step === "test"
          ? "loginProviders.error.clientMissing"
          : "loginProviders.error.notTested",
      );
  }
  if (error.code === "BACKEND_UNAVAILABLE") return t("loginProviders.noOrigin");
  return refusalText(t, error, "login_method.manage", role);
}

/** One change to the providers, then the list read again whatever it said. */
export function useProviderWrite<V, R>(
  write: (client: ApiClient, variables: V) => Promise<R>,
  handlers: {
    readonly onDone: (answer: R, variables: V) => void;
    readonly onRefused: (text: string, error: ApiError) => void;
    readonly step?: "test";
  },
) {
  return useScreenWrite(
    write,
    {
      refusal: (t, error, role) =>
        refusal(t, error, role, handlers.step ?? "other"),
      // A refusal is often news about the provider: its revision moved. How
      // many providers are on decides what the password switch offers.
      reread: (client) => [listKey(client), loginSettingsKey(client)],
      after: "settled",
    },
    handlers,
  );
}

const STATE_BADGE: Record<LoginProviderState, "green" | "amber" | "gray"> = {
  draft: "gray",
  needs_test: "amber",
  ready: "gray",
  enabled: "green",
  enabled_secret_pending: "amber",
};

function StateBadge({ state }: { readonly state: LoginProviderState }) {
  const { t } = useI18n();
  return (
    <Badge variant={STATE_BADGE[state]}>
      {t(`loginProviders.state.${state}`)}
    </Badge>
  );
}

const isOn = (provider: LoginProviderView) =>
  provider.state === "enabled" || provider.state === "enabled_secret_pending";

function ProviderTable({
  providers,
}: {
  readonly providers: readonly LoginProviderView[];
}) {
  const { t, locale } = useI18n();
  return (
    <TableContainer label={t("loginProviders.services")} framed>
      <Table aria-label={t("loginProviders.services")}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1}>
              {t("loginProviders.column.name")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="nowrap">
              {t("loginProviders.column.state")}
            </TableHead>
            <TableHead
              scope="col"
              ratio={0}
              variant="nowrap"
              className="max-md:hidden"
            >
              {t("loginProviders.column.tested")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {providers.map((provider) => (
            <TableRow key={provider.id}>
              <TableCell className="whitespace-normal py-2">
                <RowLines>
                  <TextLink asChild>
                    <Link
                      to="/settings/workspace/login/$providerId"
                      params={{ providerId: provider.id }}
                    >
                      {provider.display_name}
                    </Link>
                  </TextLink>
                  <Code
                    className="max-md:wrap-anywhere md:truncate"
                    title={provider.issuer}
                  >
                    {provider.issuer}
                  </Code>
                </RowLines>
              </TableCell>
              <TableCell variant="nowrap">
                <StateBadge state={provider.state} />
              </TableCell>
              <TableCell variant="nowrap" className="max-md:hidden">
                <Text as="span" variant="meta">
                  {provider.tested_at ? (
                    <TableTime value={provider.tested_at} locale={locale} />
                  ) : (
                    t("loginProviders.neverTested")
                  )}
                </Text>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

export function LoginProvidersScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const owns = useHasPermission(PERMISSION);
  const withheld = useWithheldReason("login_method.manage");
  const withheldId = useId();
  const list = useQuery(loginProvidersQuery(client, owns));
  const [adding, setAdding] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const cache = useQueryClient();
  const [joinError, setJoinError] = useState<string | null>(null);
  const setJoin = useProviderWrite(
    (api, body: SetLoginJoinRequest) =>
      unwrap(
        api.PUT("/v1/login-providers/join", { body }),
      ) as Promise<ListLoginProvidersResponse>,
    {
      // The answer is the list itself: shown before the re-read is in.
      onDone: (answer) => cache.setQueryData(listKey(client), answer),
      onRefused: setJoinError,
    },
  );
  if (!owns)
    return (
      <Page title={t("loginProviders.title")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return (
    <Page title={t("loginProviders.title")}>
      <SectionNavLayout
        label={t("loginProviders.sections")}
        groups={[
          {
            items: [
              ...(list.data
                ? [
                    { id: "who", label: t("loginProviders.join.section") },
                    { id: "services", label: t("loginProviders.services") },
                  ]
                : []),
              { id: "lifetimes", label: t("credentialLifetimes.title") },
              { id: "existing", label: t("credentialLifetimes.apply.title") },
              { id: "password", label: t("loginProviders.access.title") },
              { id: "danger", label: t("workspace.danger") },
            ],
          },
        ]}
      >
        {list.isPending ? (
          <Skeleton width="60%" label={t("status.loading.title")} />
        ) : list.isError ? (
          <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
        ) : (
          <>
            {/* The lifetimes further down are any owner's to change. */}
            <LockedNote
              id={withheldId}
              reason={withheld && t("loginProviders.primaryOwnerOnly")}
            />
            <LoginJoinSettings
              providers={list.data.providers}
              withheld={withheld}
              saving={setJoin.isPending ? setJoin.variables.join : undefined}
              error={joinError}
              onPick={(join) => {
                setJoinError(null);
                setJoin.mutate({
                  join,
                  providers: list.data.providers.map(({ id, revision }) => ({
                    id,
                    revision,
                  })),
                });
              }}
            />
            <SettingsSection
              {...sectionTarget("services")}
              title={t("loginProviders.services")}
              description={t("loginProviders.servicesHint")}
              actions={
                list.data.console_origin_configured ? (
                  <Withheld reason={withheld} label={t("loginProviders.add")}>
                    <Button
                      type="button"
                      size="sm"
                      disabled={withheld !== undefined}
                      onClick={(event) => {
                        setOpener(event.currentTarget);
                        setAdding(true);
                      }}
                    >
                      <Plus aria-hidden="true" />
                      {t("loginProviders.add")}
                    </Button>
                  </Withheld>
                ) : undefined
              }
            >
              {list.data.console_origin_configured ? null : (
                <Alert variant="amber" role="status">
                  <AlertDescription>
                    {t("loginProviders.noOrigin")}
                  </AlertDescription>
                </Alert>
              )}
              {list.data.providers.length === 0 ? (
                <EmptyState framed title={t("loginProviders.empty")} />
              ) : (
                <ProviderTable providers={list.data.providers} />
              )}
            </SettingsSection>
          </>
        )}
        {/* Ahead of the password section, whose danger zone ends the page. */}
        <CredentialLifetimeSettings />
        <PasswordLoginSettings />
      </SectionNavLayout>
      <AddProvider open={adding} onOpenChange={setAdding} opener={opener} />
    </Page>
  );
}

/** A button that may be locked: locked, it says why. */
function Withheld({
  reason,
  label,
  children,
}: {
  readonly reason: string | undefined;
  readonly label: string;
  readonly children: ReactElement<{ "aria-describedby"?: string }>;
}) {
  return reason === undefined ? (
    children
  ) : (
    <DisabledReason reason={reason} label={label}>
      {children}
    </DisabledReason>
  );
}

function AddProvider({
  open,
  onOpenChange,
  opener,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const create = useProviderWrite(
    (client, body: { display_name: string; issuer: string }) =>
      unwrap(client.POST("/v1/login-providers", { body })),
    {
      // The new provider's page has what to register at the provider.
      onDone: ({ provider }) =>
        void navigate({
          to: "/settings/workspace/login/$providerId",
          params: { providerId: provider.id },
        }),
      onRefused: setError,
    },
  );
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setError(null);
        onOpenChange(next);
      }}
      opener={opener}
      pending={create.isPending}
      title={t("loginProviders.add")}
      description={t("loginProviders.addDescription")}
      error={error}
      submitLabel={t("settings.create")}
      pendingLabel={t("settings.creating")}
      onSubmit={(form) => {
        setError(null);
        create.mutate({
          display_name: String(form.get("display_name")).trim(),
          issuer: String(form.get("issuer")).trim(),
        });
      }}
    >
      <Field>
        <FieldLabel>{t("loginProviders.name")}</FieldLabel>
        <Input name="display_name" required maxLength={64} autoComplete="off" />
        <FieldDescription>{t("loginProviders.nameHint")}</FieldDescription>
      </Field>
      <Field>
        <FieldLabel>{t("loginProviders.issuer")}</FieldLabel>
        <Input
          name="issuer"
          type="url"
          required
          maxLength={2048}
          autoComplete="off"
          spellCheck={false}
        />
        <FieldDescription>{t("loginProviders.issuerHint")}</FieldDescription>
      </Field>
    </FormDialog>
  );
}

type Editing =
  | "name"
  | "client"
  | "rules"
  | "secret"
  | "disable"
  | "delete"
  | null;

export function LoginProviderScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const owns = useHasPermission(PERMISSION);
  const { providerId } = useParams({
    from: "/authed/settings/workspace/login/$providerId",
  });
  const list = useQuery(loginProvidersQuery(client, owns));
  const provider = list.data?.providers.find((item) => item.id === providerId);
  const title = provider?.display_name ?? t("loginProviders.detailTitle");
  const breadcrumb = (
    <PageBreadcrumb label={t("shell.breadcrumb")}>
      <PageBreadcrumbLink asChild>
        {/* The list is this page's parent, not the page itself. */}
        <Link to={LIST} activeOptions={{ exact: true }}>
          {t("loginProviders.title")}
        </Link>
      </PageBreadcrumbLink>
    </PageBreadcrumb>
  );

  if (!owns)
    return (
      <Page title={t("loginProviders.title")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  if (list.isPending)
    return (
      <Page title={title} breadcrumb={breadcrumb}>
        <Skeleton width="60%" label={t("status.loading.title")} />
      </Page>
    );
  if (list.isError)
    return (
      <Page title={title} breadcrumb={breadcrumb}>
        <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
      </Page>
    );
  if (provider === undefined)
    return (
      <Page title={title} breadcrumb={breadcrumb}>
        <EmptyState framed title={t("loginProviders.notFound")} />
      </Page>
    );
  return (
    <Page
      title={title}
      breadcrumb={breadcrumb}
      actions={<StateBadge state={provider.state} />}
    >
      <ProviderSettings provider={provider} readAt={list.dataUpdatedAt} />
    </Page>
  );
}

/**
 * The redirect URI's origin, when this page is open on another one: a flow
 * started here comes back there, without the cookies set here.
 */
function redirectOriginElsewhere(redirectUri: string | null): string | null {
  if (!redirectUri) return null;
  try {
    const origin = new URL(redirectUri).origin;
    return origin === window.location.origin ? null : origin;
  } catch {
    return null;
  }
}

function ProviderSettings({
  provider,
  readAt,
}: {
  readonly provider: LoginProviderView;
  /** When the list read last answered, even with the same providers. */
  readonly readAt: number;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const [held, leaveFor] = useLeave();
  const access = useQuery(loginSettingsQuery(client));
  const withheld = useWithheldReason("login_method.manage");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const toConnect = useQuery({
    ...toConnectQuery(client, provider.id),
    enabled: editing === "delete",
  });
  const on = isOn(provider);
  const elsewhere = redirectOriginElsewhere(provider.redirect_uri);
  const router = useRouter();
  const location = useLocation();
  const id = { params: { path: { id: provider.id } } };
  const refused = (text: string) => setOutcome({ kind: "error", text });
  const notice = (text: string) => setOutcome({ kind: "notice", text });
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  // The revision the open form's fields were filled from. A change goes
  // under it and not under the latest one read, so a form that is older than
  // the provider is refused instead of undoing what was saved since.
  const [filledAt, setFilledAt] = useState(provider.revision);
  const [refill, setRefill] = useState(false);
  // A form refused as stale starts over on what was read since.
  if (refill && provider.revision !== filledAt) {
    setFilledAt(provider.revision);
    setRefill(false);
  }
  const open = (next: Editing, button?: HTMLElement) => {
    setOutcome(null);
    setDialogError(null);
    if (button) setOpener(button);
    if (next !== null) {
      setFilledAt(provider.revision);
      setRefill(false);
    }
    setEditing(next);
  };
  const saved = () => {
    setEditing(null);
    notice(t("loginProviders.done.saved"));
  };

  const change = useProviderWrite(
    (
      api,
      body: {
        display_name?: string;
        client_id?: string;
        token_auth_method?: LoginProviderView["token_auth_method"];
        allowed_domains?: string[];
        require_verified_email?: boolean;
      },
    ) =>
      unwrap(
        api.PATCH("/v1/login-providers/{id}", {
          params: {
            path: { id: provider.id },
            header: { "If-Match": String(filledAt) },
          },
          body,
        }),
      ),
    {
      onDone: saved,
      onRefused: (text, error) => {
        setDialogError(text);
        if (error.code === "VERSION_MISMATCH") setRefill(true);
      },
    },
  );
  // The secret on its way from the dialog to the request. Not the mutation's
  // variables: the cache keeps those for as long as this screen is mounted.
  const secretValue = useRef("");
  const setSecret = useProviderWrite(
    (api, _: undefined) => {
      const value = secretValue.current;
      secretValue.current = "";
      return unwrap(
        api.PUT("/v1/login-providers/{id}/client-secret", {
          ...id,
          body: { value },
        }),
      );
    },
    {
      onDone: (answer) => {
        setEditing(null);
        notice(
          t(
            answer.provider.pending_client_secret
              ? "loginProviders.done.secretPending"
              : "loginProviders.done.saved",
          ),
        );
      },
      onRefused: setDialogError,
    },
  );
  const refresh = useProviderWrite(
    (api, _: undefined) =>
      unwrap(api.POST("/v1/login-providers/{id}/refresh-discovery", id)),
    {
      onDone: () => notice(t("loginProviders.done.refreshed")),
      onRefused: refused,
    },
  );
  // A test rides the flow a sign-in rides, so it leaves the way one does.
  const test = useProviderWrite(
    (api, _: undefined) =>
      leaveFor(
        async () =>
          (await unwrap(api.POST("/v1/login-providers/{id}/test/start", id)))
            .authorization_url,
      ),
    { onDone: () => {}, onRefused: refused, step: "test" },
  );
  // Turned on or off, the button pressed leaves the screen (or the dialog
  // has nothing to give the keyboard back to); it goes on to the switch the
  // other way. Tried once, when both the write is over and a read newer
  // than its answer is in, in whichever order they come: while the write
  // is on its way the turning-off button is `disabled` and cannot take
  // focus. A read still showing the old state drops the try, as the
  // password login's danger zone does.
  const enableRef = useRef<HTMLButtonElement>(null);
  const disableRef = useRef<HTMLButtonElement>(null);
  const focusSwitch = useRef<{
    readonly to: "enable" | "disable";
    readonly readAt: number;
  } | null>(null);
  const shownAt = useRef(readAt);
  shownAt.current = readAt;
  const enable = useProviderWrite(
    (api, _: undefined) =>
      unwrap(api.POST("/v1/login-providers/{id}/enable", id)),
    {
      onDone: () => {
        focusSwitch.current = { to: "disable", readAt: shownAt.current };
        notice(t("loginProviders.done.enabled"));
      },
      onRefused: refused,
    },
  );
  const disable = useProviderWrite(
    (api, _: undefined) =>
      unwrap(api.POST("/v1/login-providers/{id}/disable", id)),
    {
      onDone: (answer) => {
        focusSwitch.current = { to: "enable", readAt: shownAt.current };
        setEditing(null);
        notice(
          t("loginProviders.done.disabled", { count: answer.sessions_revoked }),
        );
      },
      onRefused: setDialogError,
    },
  );
  const remove = useProviderWrite(
    (api, _: undefined) => unwrap(api.DELETE("/v1/login-providers/{id}", id)),
    {
      onDone: () => void navigate({ to: LIST }),
      onRefused: setDialogError,
    },
  );
  const busy =
    change.isPending ||
    setSecret.isPending ||
    refresh.isPending ||
    test.isPending ||
    enable.isPending ||
    disable.isPending ||
    remove.isPending;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a read answers or a write ends
  useEffect(() => {
    const ask = focusSwitch.current;
    if (ask === null || busy || readAt === ask.readAt) return;
    focusSwitch.current = null;
    if (on !== (ask.to === "disable") || !focusLeftBehind(true)) return;
    focusOrReason((ask.to === "enable" ? enableRef : disableRef).current);
  }, [readAt, busy]);
  const locked = on ? t("loginProviders.lockedWhileOn") : undefined;
  // The server keeps the last provider on while passwords are closed: with
  // it off, nobody but the primary owner could sign in.
  const lastWhileClosed =
    access.data?.settings.password_login === "emergency_only" &&
    access.data.settings.enabled_providers <= 1;

  return (
    <div className={SECTIONS}>
      <OutcomeLine outcome={outcome} live />
      <SettingsSection
        title={t("loginProviders.section.general")}
        rows={
          <>
            <SettingRow
              title={t("loginProviders.name")}
              meta={provider.display_name}
              actions={
                <Action
                  label={t("loginProviders.rename")}
                  reason={withheld}
                  busy={busy}
                  onClick={(button) => open("name", button)}
                />
              }
            />
            <SettingRow
              title={t("loginProviders.issuer")}
              meta={
                <Code className="max-w-full truncate" title={provider.issuer}>
                  {provider.issuer}
                </Code>
              }
              actions={
                <CopyButton
                  value={provider.issuer}
                  variant="outline"
                  size="sm"
                  label={t("loginProviders.copy")}
                  description={t("loginProviders.issuer")}
                  copiedMessage={t("loginProviders.copied")}
                  icon="copy"
                  onResult={(ok) => {
                    if (!ok) refused(t("loginProviders.copyFailed"));
                  }}
                />
              }
            />
          </>
        }
      />
      <SettingsSection
        title={t("loginProviders.section.register")}
        description={t("loginProviders.section.registerHint")}
        rows={
          <>
            <SettingRow
              title={t("loginProviders.redirectUri")}
              meta={
                provider.redirect_uri ? (
                  <Code
                    className="max-w-full truncate"
                    title={provider.redirect_uri}
                  >
                    {provider.redirect_uri}
                  </Code>
                ) : (
                  t("loginProviders.redirectUriNone")
                )
              }
              actions={
                provider.redirect_uri ? (
                  <CopyButton
                    value={provider.redirect_uri}
                    variant="outline"
                    size="sm"
                    label={t("loginProviders.copy")}
                    description={t("loginProviders.redirectUri")}
                    copiedMessage={t("loginProviders.copied")}
                    icon="copy"
                    onResult={(ok) => {
                      if (!ok) refused(t("loginProviders.copyFailed"));
                    }}
                  />
                ) : null
              }
            />
            <SettingRow
              title={t("loginProviders.hosts")}
              meta={provider.endpoint_hosts.map((host) => (
                <Code key={host} className="wrap-anywhere mr-2">
                  {host}
                </Code>
              ))}
              description={t("loginProviders.hostsHint")}
            />
            <SettingRow
              title={t("loginProviders.discovery")}
              meta={
                // One line: a row's lines stack.
                <Text as="span" variant="meta">
                  {t("loginProviders.discoveryChecked")}{" "}
                  <TableTime
                    value={provider.discovery_checked_at}
                    locale={locale}
                  />
                </Text>
              }
              actions={
                <Action
                  label={t("loginProviders.refresh")}
                  working={refresh.isPending && t("loginProviders.refreshing")}
                  reason={withheld ?? locked}
                  busy={busy}
                  onClick={() => {
                    setOutcome(null);
                    refresh.mutate(undefined);
                  }}
                />
              }
            />
          </>
        }
      />
      <SettingsSection
        title={t("loginProviders.section.client")}
        description={t("loginProviders.section.clientHint")}
        rows={
          <>
            <SettingRow
              title={t("loginProviders.clientId")}
              meta={
                provider.client_id ? (
                  <Code
                    className="max-w-full truncate"
                    title={provider.client_id}
                  >
                    {provider.client_id}
                  </Code>
                ) : (
                  t("loginProviders.unset")
                )
              }
              actions={
                <Action
                  label={t("loginProviders.clientEdit")}
                  reason={withheld ?? locked}
                  busy={busy}
                  onClick={(button) => open("client", button)}
                />
              }
            />
            <SettingRow
              title={t("loginProviders.authMethod")}
              meta={t(
                `loginProviders.authMethod.${provider.token_auth_method}`,
              )}
            />
            <SettingRow
              title={t("loginProviders.secret")}
              meta={
                provider.client_secret
                  ? t("loginProviders.secretStored", {
                      last4: provider.client_secret.last4,
                    })
                  : t("loginProviders.unset")
              }
              description={
                provider.pending_client_secret
                  ? t("loginProviders.secretPending", {
                      last4: provider.pending_client_secret.last4,
                    })
                  : undefined
              }
              actions={
                <Action
                  label={t(
                    provider.client_secret
                      ? "loginProviders.secretChange"
                      : "loginProviders.secretSet",
                  )}
                  reason={withheld}
                  busy={busy}
                  onClick={(button) => open("secret", button)}
                />
              }
            />
          </>
        }
      />
      <SettingsSection
        title={t("loginProviders.section.rules")}
        description={t("loginProviders.section.rulesHint")}
        actions={
          <Action
            label={t("loginProviders.rulesEdit")}
            reason={withheld}
            busy={busy}
            onClick={(button) => open("rules", button)}
          />
        }
        rows={
          <>
            <SettingRow
              title={t("loginProviders.domains")}
              meta={
                provider.allowed_domains.length > 0
                  ? provider.allowed_domains.join(", ")
                  : t("loginProviders.domainsAny")
              }
            />
            <SettingRow
              title={t("loginProviders.jit")}
              meta={
                <span>
                  {t(
                    provider.jit_role === null
                      ? "loginProviders.jit.off"
                      : "loginProviders.jit.member",
                  )}
                  {" · "}
                  {t("loginProviders.join.elsewhere")}{" "}
                  <TextLink asChild>
                    <Link to={LIST} hash="who">
                      {t("loginProviders.join.section")}
                    </Link>
                  </TextLink>
                </span>
              }
              // Saved before every issuer needed a domain list for this.
              description={
                provider.jit_role !== null &&
                provider.allowed_domains.length === 0
                  ? t("loginProviders.jitOpen")
                  : undefined
              }
            />
            <SettingRow
              title={t("loginProviders.verified")}
              meta={t(
                provider.require_verified_email
                  ? "loginProviders.verified.required"
                  : "loginProviders.verified.optional",
              )}
            />
          </>
        }
      />
      <SettingsSection
        title={t("loginProviders.section.test")}
        description={t(`loginProviders.stateHint.${provider.state}`)}
        rows={
          <>
            <SettingRow
              title={t("loginProviders.test")}
              badge={
                provider.tested_at ? null : (
                  <Tooltip>
                    <TooltipTrigger asChild={true}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-6 text-(color:--werft-tone-caution-fg)"
                        aria-label={t("loginProviders.neverTested")}
                        data-slot="never-tested"
                      >
                        <CircleAlert aria-hidden="true" className="size-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t("loginProviders.error.notTested")}
                    </TooltipContent>
                  </Tooltip>
                )
              }
              meta={
                provider.tested_at || elsewhere ? (
                  <>
                    {provider.tested_at ? (
                      <Text as="span" variant="meta">
                        {t("loginProviders.testedAt")}{" "}
                        <TableTime value={provider.tested_at} locale={locale} />
                      </Text>
                    ) : null}
                    {elsewhere ? (
                      <Text
                        as="span"
                        variant="meta"
                        data-slot="test-elsewhere"
                        className="text-(color:--werft-tone-caution-fg)"
                      >
                        {t("loginProviders.testElsewhere", {
                          origin: elsewhere,
                        })}{" "}
                        <TextLink
                          underline="always"
                          href={`${elsewhere}${router.history.createHref(location.href)}`}
                        >
                          {t("loginProviders.testElsewhereLink")}
                        </TextLink>
                      </Text>
                    ) : null}
                  </>
                ) : null
              }
              description={t("loginProviders.testHint")}
              actions={
                <Action
                  label={t("loginProviders.test")}
                  working={test.isPending && t("loginProviders.testStarting")}
                  reason={
                    withheld ??
                    (provider.state === "draft"
                      ? t("loginProviders.error.clientMissing")
                      : undefined)
                  }
                  busy={busy || held}
                  onClick={() => {
                    setOutcome(null);
                    test.mutate(undefined);
                  }}
                />
              }
            />
            {on ? null : (
              <SettingRow
                title={t("loginProviders.enable")}
                actions={
                  <Action
                    label={t("loginProviders.enable")}
                    working={enable.isPending && t("loginProviders.enabling")}
                    reason={
                      withheld ??
                      (provider.state === "ready"
                        ? undefined
                        : t("loginProviders.error.notTested"))
                    }
                    busy={busy}
                    buttonRef={enableRef}
                    onClick={() => {
                      setOutcome(null);
                      enable.mutate(undefined);
                    }}
                  />
                }
              />
            )}
          </>
        }
      />
      <AutomaticDeactivation
        key={provider.id}
        provider={provider}
        on={on}
        withheld={withheld}
      />
      <DangerZone title={t("workspace.danger")}>
        <DangerZoneRow
          title={t("loginProviders.disableRow")}
          description={t("loginProviders.disableDescription")}
          actionLabel={t("loginProviders.disable")}
          actionRef={disableRef}
          disabled={busy}
          reason={
            withheld ??
            (on
              ? lastWhileClosed
                ? t("loginProviders.disableReason.last")
                : undefined
              : t("loginProviders.disableReason"))
          }
          onAction={() => open("disable")}
        />
        <DangerZoneRow
          title={t("loginProviders.deleteRow")}
          description={t("loginProviders.deleteDescription")}
          actionLabel={t("loginProviders.delete")}
          disabled={busy}
          reason={
            withheld ?? (on ? t("loginProviders.deleteReason") : undefined)
          }
          onAction={() => open("delete")}
        />
      </DangerZone>
      <FormDialog
        open={editing === "name"}
        onOpenChange={(next) => open(next ? "name" : null)}
        opener={opener}
        pending={change.isPending}
        title={t("loginProviders.rename")}
        description={t("loginProviders.nameHint")}
        error={dialogError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => {
          setDialogError(null);
          change.mutate({
            display_name: String(form.get("display_name")).trim(),
          });
        }}
      >
        <Fragment key={filledAt}>
          <Field>
            <FieldLabel>{t("loginProviders.name")}</FieldLabel>
            <Input
              name="display_name"
              required
              maxLength={64}
              autoComplete="off"
              defaultValue={provider.display_name}
            />
          </Field>
        </Fragment>
      </FormDialog>
      <FormDialog
        open={editing === "client"}
        onOpenChange={(next) => open(next ? "client" : null)}
        opener={opener}
        pending={change.isPending}
        title={t("loginProviders.clientEditTitle")}
        description={t("loginProviders.clientEditDescription")}
        error={dialogError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => {
          setDialogError(null);
          change.mutate({
            client_id: String(form.get("client_id")).trim(),
            token_auth_method: String(
              form.get("token_auth_method"),
            ) as LoginProviderView["token_auth_method"],
          });
        }}
      >
        <Fragment key={filledAt}>
          <Field>
            <FieldLabel>{t("loginProviders.clientId")}</FieldLabel>
            <Input
              name="client_id"
              required
              maxLength={512}
              autoComplete="off"
              spellCheck={false}
              defaultValue={provider.client_id ?? ""}
            />
          </Field>
          <Field>
            <FieldLabel>{t("loginProviders.authMethod")}</FieldLabel>
            <NativeSelect
              name="token_auth_method"
              defaultValue={provider.token_auth_method}
            >
              <NativeSelectOption value="client_secret_basic">
                {t("loginProviders.authMethod.client_secret_basic")}
              </NativeSelectOption>
              <NativeSelectOption value="client_secret_post">
                {t("loginProviders.authMethod.client_secret_post")}
              </NativeSelectOption>
            </NativeSelect>
          </Field>
        </Fragment>
      </FormDialog>
      <FormDialog
        open={editing === "rules"}
        onOpenChange={(next) => open(next ? "rules" : null)}
        opener={opener}
        pending={change.isPending}
        title={t("loginProviders.section.rules")}
        description={t("loginProviders.rulesEditDescription")}
        error={dialogError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => {
          setDialogError(null);
          const verified = form.get("require_verified_email");
          const domains = String(form.get("allowed_domains"))
            .toLowerCase()
            .split(/[\s,]+/)
            .filter(Boolean);
          const wrong = domains.find(
            (domain) => !LOGIN_DOMAIN_PATTERN.test(domain),
          );
          if (wrong !== undefined || domains.length > LOGIN_DOMAINS_MAX) {
            setDialogError(
              wrong === undefined
                ? t("loginProviders.domainsTooMany", { max: LOGIN_DOMAINS_MAX })
                : t("loginProviders.domainInvalid", { domain: wrong }),
            );
            return;
          }
          change.mutate({
            allowed_domains: domains,
            // Not in the form of a provider that cannot change it.
            ...(verified === null
              ? {}
              : { require_verified_email: verified === "true" }),
          });
        }}
      >
        <Fragment key={filledAt}>
          <Field>
            <FieldLabel>{t("loginProviders.domains")}</FieldLabel>
            <Input
              name="allowed_domains"
              // Joining without an invite takes a domain list to go by; one
              // saved with none keeps its other settings editable.
              required={
                provider.jit_role !== null &&
                provider.allowed_domains.length > 0
              }
              autoComplete="off"
              spellCheck={false}
              placeholder="example.com"
              defaultValue={provider.allowed_domains.join(", ")}
            />
            <FieldDescription>
              {t("loginProviders.domainsHint", { max: LOGIN_DOMAINS_MAX })}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t("loginProviders.verified")}</FieldLabel>
            {/* The server refuses a Google provider that does not require a
                verified email; the screen does not offer it. */}
            {provider.issuer === GOOGLE_ISSUER ? (
              <FieldDescription>
                {t("loginProviders.verifiedGoogle")}
              </FieldDescription>
            ) : (
              <>
                <NativeSelect
                  name="require_verified_email"
                  defaultValue={String(provider.require_verified_email)}
                >
                  <NativeSelectOption value="true">
                    {t("loginProviders.verified.required")}
                  </NativeSelectOption>
                  <NativeSelectOption value="false">
                    {t("loginProviders.verified.optional")}
                  </NativeSelectOption>
                </NativeSelect>
                <FieldDescription>
                  {t("loginProviders.verifiedHint")}
                </FieldDescription>
              </>
            )}
          </Field>
        </Fragment>
      </FormDialog>
      <FormDialog
        open={editing === "secret"}
        onOpenChange={(next) => open(next ? "secret" : null)}
        opener={opener}
        pending={setSecret.isPending}
        title={t("loginProviders.secretTitle")}
        description={t(
          on
            ? "loginProviders.secretDescriptionOn"
            : "loginProviders.secretDescriptionOff",
        )}
        error={dialogError}
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={(form) => {
          setDialogError(null);
          secretValue.current = String(form.get("value"));
          setSecret.mutate(undefined);
        }}
      >
        <SecretInput label={t("loginProviders.secret")} />
      </FormDialog>
      <ConfirmDialog
        open={editing === "disable"}
        onOpenChange={(next) => open(next ? "disable" : null)}
        title={t("loginProviders.disableTitle", {
          name: provider.display_name,
        })}
        consequence={t("loginProviders.disableConsequence")}
        confirmLabel={t("loginProviders.disable")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={disable.isPending}
        onConfirm={() => disable.mutate(undefined)}
      >
        <RefusalNote>{dialogError}</RefusalNote>
      </ConfirmDialog>
      <ConfirmDialog
        open={editing === "delete"}
        onOpenChange={(next) => open(next ? "delete" : null)}
        title={t("loginProviders.deleteTitle", { name: provider.display_name })}
        consequence={t("loginProviders.deleteConsequence")}
        confirmLabel={t("loginProviders.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={remove.isPending}
        // Not before it is known whether anybody has to do something first.
        confirmDisabled={toConnect.isLoading}
        onConfirm={() => remove.mutate(undefined)}
      >
        <ToConnectOnceDeleted
          people={toConnect.data ?? []}
          unknown={toConnect.isError}
        />
        <RefusalNote>{dialogError}</RefusalNote>
      </ConfirmDialog>
    </div>
  );
}
