import {
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  GitHubApp,
  GitHubCeiling,
  GitHubSettingsInstallation,
  GitHubSettingsResponse,
} from "@werft-ai/contracts";
import { githubAppWarnings } from "@werft-ai/core/forms";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  ConfirmDialog,
  CopyButton,
  cn,
  DangerZoneRow,
  EmptyState,
  formatTimestamp,
  IntegrationHeader,
  Link,
  Page,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RelativeTime,
  RowMenu,
  RowMenuItem,
  RowMenuLink,
  SettingsSection,
  Skeleton,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
  type TimestampLocale,
} from "@werft-ai/ui";
import { ArrowUpRight, Plus } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { KEY_SERVICE_UNUSABLE } from "../api/retry.ts";
import {
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { GitHubTileMark } from "../components/brand-marks.tsx";
import {
  ConnectionPage,
  ConnectionParts,
} from "../components/connection-page.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { SummaryDot } from "../components/member-table.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { AgentNames } from "../components/using-agents.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { appsKey, gitHubAppsQuery } from "./github-apps-data.ts";
import {
  appShortfalls,
  followShortfall,
  type NamedConnection,
  namedConnections,
  neededFor,
  permissionsUrl,
  type Shortfall,
  unapproved,
} from "./github-permission-table.ts";
import { sectionTarget } from "./section-target.ts";
import {
  FeatureList,
  featureName,
  githubSettingsKey,
  permissionName,
  permissionsText,
  useGitHubSettings,
} from "./workspace-github-access.tsx";
import {
  AddAppDialog,
  type AddAppStep,
  NewKeyDialog,
} from "./workspace-github-app-dialogs.tsx";
import { githubNavigation } from "./workspace-github-new-app.tsx";
import { ReceiveDialog, receivesLate } from "./workspace-github-receive.tsx";
import {
  defaultInstallation,
  installationRequired,
  RepositorySheet,
  repositoriesKey,
  useRepositoryPage,
} from "./workspace-github-repositories.tsx";
import { GitHubUserLinkRow } from "./workspace-github-user-link.tsx";
import { GitHubWebhookSetting } from "./workspace-github-webhook.tsx";
import {
  SETTINGS_CARD as CARD,
  type OnOutcome,
} from "./workspace-settings.tsx";

const GITHUB_WEB = "https://github.com/";
/** The address GitHub's setup URL brings the browser back to. */
export type GitHubSetupSearch = {
  installation_id?: number;
  state?: string;
};

export function gitHubSetupSearch(
  search: Record<string, unknown>,
): GitHubSetupSearch {
  const id = Number(search.installation_id);
  return {
    ...(Number.isSafeInteger(id) && id > 0 ? { installation_id: id } : {}),
    ...(typeof search.state === "string" ? { state: search.state } : {}),
  };
}

/** "2026. 10. 30.": formatTimestamp without its time. */
const dateOf = (iso: string, locale: TimestampLocale) =>
  formatTimestamp(iso, locale).replace(/,? \d{2}:\d{2}$/, "");

/** The workspace's GitHub: the Apps agents reach GitHub with and where they are installed. */
function WorkspaceGitHubScreen() {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const settings = useGitHubSettings();
  useSetupReturn(setOutcome);
  return (
    <>
      <OutcomeLine outcome={outcome} live />
      {settings.isPending ? (
        <div className={CARD}>
          <Skeleton width="40%" label={t("status.loading.title")} />
        </div>
      ) : settings.isError ? (
        <LoadFailure
          error={settings.error}
          onRetry={() => void settings.refetch()}
        />
      ) : (
        <GitHubConnection settings={settings} onOutcome={setOutcome} />
      )}
    </>
  );
}

export function WorkspaceGitHubRoute() {
  const { t } = useI18n();
  // Owners only; a member's request is not sent.
  if (!useHasPermission("workspace.manage"))
    return <StatusScreen kind="forbidden" />;
  return (
    <Page title={t("menu.github")}>
      <WorkspaceGitHubScreen />
    </Page>
  );
}

/**
 * Back from GitHub's install page with `installation_id` and the state the
 * console started: record who connected it, once, and wipe both from the
 * address bar.
 */
function useSetupReturn(onOutcome: OnOutcome) {
  const search = useSearch({
    from: "/authed/settings/workspace/integrations/github",
  });
  const [sent] = useState(() => search);
  const navigate = useNavigate();
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const workspaceId = useMe()?.workspace?.id;
  const started = useRef(false);
  useEffect(() => {
    if (started.current || workspaceId === undefined) return;
    if (sent.installation_id === undefined || sent.state === undefined) return;
    started.current = true;
    void navigate({
      to: "/settings/workspace/integrations/github",
      search: {},
      replace: true,
    });
    void unwrap(
      client.POST("/v1/workspaces/{id}/github-apps/installations/complete", {
        params: { path: { id: workspaceId } },
        body: { installation_id: sent.installation_id, state: sent.state },
      }),
    ).then(
      () => {
        onOutcome({ kind: "notice", text: t("github.install.done") });
        void queryClient.invalidateQueries({
          queryKey: githubSettingsKey(client, workspaceId),
        });
      },
      (error: unknown) =>
        onOutcome({
          kind: "error",
          text:
            isApiError(error) && reasonCode(error) === "state_invalid"
              ? t("github.install.stateInvalid")
              : isApiError(error, KEY_SERVICE_UNUSABLE)
                ? t(errorKey(KEY_SERVICE_UNUSABLE))
                : t("github.install.notRecorded"),
        }),
    );
  }, [sent, workspaceId, navigate, client, queryClient, onOutcome, t]);
}

/** The keys' dates and who saved them; only owners read these. */
function useKeyLines() {
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  return useQuery({
    ...gitHubAppsQuery(client, workspaceId),
    enabled: workspaceId !== "",
  });
}

const APP_SECTION = "github-app";

function GitHubConnection({
  settings,
  onOutcome,
}: {
  readonly settings: UseQueryResult<GitHubSettingsResponse> & {
    readonly data: GitHubSettingsResponse;
  };
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const workspaceId = useMe()?.workspace?.id ?? "";
  // Apart from the Apps: it decides where every App's webhook enters.
  const canSetWebhook = useHasPermission("installation.settings.manage");
  const [adding, setAdding] = useState<AddAppStep | null>(null);
  const sheet = useOpened("repositories");
  // The button a dialog opened from, to focus again as it closes.
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const add = (step: AddAppStep, from: HTMLElement) => {
    setOpener(from);
    setAdding(step);
  };
  const [removing, setRemoving] = useState<NamedConnection | null>(null);
  const appsHeadingRef = useRef<HTMLHeadingElement>(null);
  const appSection = () => document.getElementById(APP_SECTION);
  const connections = namedConnections(settings.data);
  const accounts = new Set(
    connections.flatMap((connection) =>
      connection.installations.map((installation) => installation.account),
    ),
  );
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: githubSettingsKey(client, workspaceId),
      }),
      queryClient.invalidateQueries({ queryKey: appsKey(client, workspaceId) }),
      queryClient.invalidateQueries({
        queryKey: repositoriesKey(client, workspaceId),
      }),
    ]);
  const connected = connections.length > 0;
  const webhook = canSetWebhook ? (
    <GitHubWebhookSetting onOutcome={onOutcome} />
  ) : null;

  return (
    <>
      <ConnectionPage
        status={
          <IntegrationHeader
            icon={GitHubTileMark}
            title="GitHub"
            status={
              connected ? (
                <HeadState
                  connections={connections}
                  ceiling={settings.data.ceiling}
                />
              ) : undefined
            }
            summary={
              connected
                ? t("github.card.counts", {
                    apps: connections.length,
                    accounts: accounts.size,
                  })
                : t("github.card.none")
            }
          />
        }
        target={
          connected && {
            id: "github-access",
            title: "connection.repositories",
            body: (
              <ConnectionParts>
                <Installations
                  connections={connections}
                  onOutcome={onOutcome}
                />
                <Repositories
                  connections={connections}
                  onOpen={(from) => {
                    setOpener(from);
                    sheet.setOpen(true);
                  }}
                />
              </ConnectionParts>
            ),
          }
        }
        features={
          connected && {
            id: "github-features",
            body: (
              <ConnectionParts>
                <SettingsSection
                  {...sectionTarget("github_ceiling")}
                  titleAs="h3"
                  title={t("connection.features")}
                  description={t("github.ceiling.hint")}
                >
                  <FeatureList settings={settings} onOutcome={onOutcome} />
                </SettingsSection>
                <GitHubUserLinkRow settings={settings} onOutcome={onOutcome} />
              </ConnectionParts>
            ),
          }
        }
        app={{
          id: APP_SECTION,
          body: (
            <ConnectionParts>
              {connected ? (
                <AppList
                  connections={connections}
                  ceiling={settings.data.ceiling}
                  headingRef={appsHeadingRef}
                  onAdd={(from) => add("choose", from)}
                  onOutcome={onOutcome}
                  onChanged={refresh}
                />
              ) : (
                <>
                  <EmptyState
                    framed
                    size="sm"
                    title={t("github.empty.title")}
                    description={t("github.empty.hint")}
                    action={
                      <Button
                        type="button"
                        onClick={(event) => add("new", event.currentTarget)}
                      >
                        {t("github.empty.create")}
                      </Button>
                    }
                    secondaryAction={
                      <Button
                        type="button"
                        variant="outline"
                        onClick={(event) =>
                          add("existing", event.currentTarget)
                        }
                      >
                        {t("github.add.existing")}
                      </Button>
                    }
                  />
                  {webhook}
                </>
              )}
            </ConnectionParts>
          ),
        }}
        advanced={
          connected &&
          webhook !== null && {
            id: "github-advanced",
            parts: [t("github.webhook.title")],
            ids: ["github-webhook"],
            body: webhook,
          }
        }
        danger={
          connected && {
            id: "github-danger",
            body: connections.map((connection) => (
              <DangerZoneRow
                key={connection.connection_id}
                title={t("github.apps.removeRow", { name: connection.name })}
                description={t("github.apps.removeRowHint")}
                actionLabel={t("github.apps.remove")}
                onAction={() => setRemoving(connection)}
              />
            )),
          }
        }
      />
      <AddAppDialog
        step={adding}
        onStep={setAdding}
        blocked={settings.data.oauth.callback_url === null}
        opener={opener}
        onOutcome={onOutcome}
        onAdded={() => {
          // The first App replaces the empty state and the button with it.
          setOpener(appSection());
          void refresh();
        }}
      />
      <RepositorySheet
        open={sheet.open}
        onOpenChange={sheet.setOpen}
        opener={opener}
        connections={connections}
        onOutcome={onOutcome}
      />
      <RemoveApp
        connection={removing}
        connections={connections}
        onClose={() => setRemoving(null)}
        onOutcome={onOutcome}
        onRemoved={async () => {
          await refresh();
          // The row and its button are gone; the App list (or, with the last
          // App gone, its section) takes the focus.
          (appsHeadingRef.current ?? appSection())?.focus();
        }}
      />
    </>
  );
}

/**
 * "조직 추가": the App's install page on GitHub, through a state the console
 * keeps so it can say who connected the installation. With several Apps,
 * a menu picks which one is installed.
 */
function AddAccount({
  connections,
  onOutcome,
}: {
  readonly connections: readonly NamedConnection[];
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const start = useMutation<{ install_url: string }, ApiError, string>({
    mutationFn: (connectionId) =>
      unwrap(
        client.POST(
          "/v1/workspaces/{id}/github-apps/{connectionId}/installations/start",
          { params: { path: { id: workspaceId, connectionId } } },
        ),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: ({ install_url }) => {
      if (install_url.startsWith(GITHUB_WEB)) {
        githubNavigation.assign(install_url);
      }
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });
  const text = (
    <>
      <Plus aria-hidden="true" />
      {t("github.card.addAccount")}
    </>
  );
  const only = connections.length === 1 ? connections[0] : undefined;
  if (only) {
    return (
      <Button
        type="button"
        variant="outline"
        aria-disabled={start.isPending || undefined}
        once={true}
        onClick={() => {
          if (!start.isPending) start.mutate(only.connection_id);
        }}
      >
        {text}
      </Button>
    );
  }
  return (
    <RowMenu label={t("github.card.addAccount")} text={text}>
      {(close) =>
        connections.map((connection) => (
          <RowMenuItem
            key={connection.connection_id}
            onSelect={() => {
              close();
              if (!start.isPending) start.mutate(connection.connection_id);
            }}
          >
            {t("github.card.install", { name: connection.name })}
          </RowMenuItem>
        ))
      }
    </RowMenu>
  );
}

type AppState = "rejected" | "short" | "pending" | "unknown" | "ok";

function appState(
  connection: NamedConnection,
  shortfalls: readonly Shortfall[],
): AppState {
  if (connection.key_status === "rejected") return "rejected";
  if (shortfalls.length > 0) return "short";
  if (
    connection.installations.some(
      (installation) => installation.status === "approval_pending",
    )
  ) {
    return "pending";
  }
  return connection.key_status === "unknown" ? "unknown" : "ok";
}

// A refused key is said first; then one App that works is a connection.
const HEAD_ORDER = ["rejected", "ok", "short", "pending", "unknown"] as const;

/** How the workspace stands with GitHub, by all of its Apps. */
function HeadState({
  connections,
  ceiling,
}: {
  readonly connections: readonly NamedConnection[];
  readonly ceiling: GitHubCeiling;
}) {
  const states = connections.map((connection) =>
    appState(connection, appShortfalls(connection, ceiling)),
  );
  return (
    <AppStateText
      state={HEAD_ORDER.find((state) => states.includes(state)) ?? "unknown"}
      pending={connections.reduce(
        (sum, { installations }) =>
          sum +
          installations.filter(({ status }) => status === "approval_pending")
            .length,
        0,
      )}
    />
  );
}

function AppList({
  connections,
  ceiling,
  headingRef,
  onAdd,
  onOutcome,
  onChanged,
}: {
  readonly connections: readonly NamedConnection[];
  readonly ceiling: GitHubCeiling;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly onAdd: (from: HTMLElement) => void;
  readonly onOutcome: OnOutcome;
  readonly onChanged: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const keys = useKeyLines();
  const [newKey, setNewKey] = useState<NamedConnection | null>(null);
  // Kept past the close: the dialog reads it as it closes.
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [receiving, setReceiving] =
    useState<ComponentProps<typeof ReceiveDialog>["target"]>(null);
  const lineOf = (connection: NamedConnection) =>
    keys.data?.github_apps.find(
      (app) => app.connection_id === connection.connection_id,
    );
  return (
    <>
      <SettingsSection
        {...sectionTarget("github-apps")}
        titleAs="h3"
        titleRef={headingRef}
        title={t("github.apps.title")}
        description={t("github.apps.hint")}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            onClick={(event) => onAdd(event.currentTarget)}
          >
            <Plus aria-hidden="true" />
            {t("github.apps.add")}
          </Button>
        }
      >
        <TableContainer label={t("github.apps.label")} framed>
          <Table aria-label={t("github.apps.label")} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={1}>
                  {t("github.table.app")}
                </TableHead>
                <TableHead scope="col" ratio={0} variant="nowrap">
                  {t("github.table.status")}
                </TableHead>
                <TableHead scope="col" ratio={0} variant="actions">
                  <span className="sr-only">{t("github.table.menu")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {connections.map((connection) => (
                <AppRow
                  key={connection.connection_id}
                  connection={connection}
                  ceiling={ceiling}
                  keyLine={lineOf(connection)}
                  onNewKey={(from) => {
                    setOpener(from);
                    setNewKey(connection);
                  }}
                  onReceive={(from) => {
                    const webhook = lineOf(connection)?.webhook;
                    if (!webhook) return;
                    setOpener(from);
                    setReceiving({ connection, webhook });
                  }}
                />
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </SettingsSection>
      <NewKeyDialog
        connection={newKey}
        opener={opener}
        onClose={() => setNewKey(null)}
        onOutcome={onOutcome}
        onSaved={() => void onChanged()}
      />
      <ReceiveDialog
        target={receiving}
        opener={opener}
        fallback={headingRef}
        onClose={() => setReceiving(null)}
        onSaved={() => void onChanged()}
      />
    </>
  );
}

function AppRow({
  connection,
  ceiling,
  keyLine,
  onNewKey,
  onReceive,
}: {
  readonly connection: NamedConnection;
  readonly ceiling: GitHubCeiling;
  readonly keyLine: GitHubApp | undefined;
  readonly onNewKey: (opener: HTMLElement | null) => void;
  readonly onReceive: (opener: HTMLElement | null) => void;
}) {
  const { t, locale } = useI18n();
  const shortfalls = appShortfalls(connection, ceiling);
  const state = appState(connection, shortfalls);
  const pending = connection.installations.filter(
    (installation) => installation.status === "approval_pending",
  );
  const key = keyLine?.private_key;
  const meta = key
    ? key.updated_by
      ? t("github.apps.keyLine", {
          id: String(connection.app_id),
          at: dateOf(key.updated_at, locale),
          by: key.updated_by.display_name,
        })
      : t("github.apps.keyLineAt", {
          id: String(connection.app_id),
          at: dateOf(key.updated_at, locale),
        })
    : t("github.apps.idLine", { id: String(connection.app_id) });
  return (
    <TableRow>
      {/* Wraps: what the App needs from its owner is read in full. */}
      <TableCell role="rowheader" className="whitespace-normal py-2">
        <div className="flex w-full min-w-0 flex-col gap-2">
          <div className="flex min-w-0 flex-col gap-(--werft-row-line-gap)">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Text as="span" weight="medium" truncate>
                {connection.name}
              </Text>
              <Badge>{t(`github.role.${connection.role}`)}</Badge>
              <WideBadge connection={connection} />
            </div>
            <Text as="span" variant="meta">
              <span className="as-rows:hidden">{meta}</span>
              <span className="hidden as-rows:block">
                <TableFacts
                  facts={[
                    <AppStateText
                      key="state"
                      state={state}
                      pending={pending.length}
                    />,
                    meta,
                  ]}
                />
              </span>
            </Text>
            {receivesLate(keyLine) ? (
              <Text variant="meta">
                {t("github.receive.late")}{" "}
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0 text-[length:inherit]"
                  aria-haspopup="dialog"
                  aria-label={t("github.receive.turnOnFor", {
                    name: connection.name,
                  })}
                  onClick={(event) => onReceive(event.currentTarget)}
                >
                  {t("github.receive.turnOn")}
                </Button>
              </Text>
            ) : null}
          </div>
          <AppNotes
            connection={connection}
            state={state}
            shortfalls={shortfalls}
            pending={pending}
          />
          {state === "rejected" ? null : (
            <FollowBlock
              connection={connection}
              webhook={keyLine?.webhook?.url != null}
              linked={state === "short"}
            />
          )}
        </div>
      </TableCell>
      <TableCell variant="nowrap">
        <AppStateText state={state} pending={pending.length} />
      </TableCell>
      <TableCell variant="actions" keepOnPhone>
        {/* Disconnecting lives in the page's danger zone. */}
        <RowMenu label={t("github.apps.menu", { name: connection.name })}>
          {(close) => (
            <>
              <RowMenuItem onSelect={() => onNewKey(close())}>
                {t("github.apps.newKey")}
              </RowMenuItem>
              {keyLine?.webhook?.url == null ? null : (
                <RowMenuItem onSelect={() => onReceive(close())}>
                  {t(
                    receivesLate(keyLine)
                      ? "github.receive.menuOn"
                      : "github.receive.menuRenew",
                  )}
                </RowMenuItem>
              )}
            </>
          )}
        </RowMenu>
      </TableCell>
    </TableRow>
  );
}

/** What the App needs from its owner, under its name in the table. */
function AppNotes({
  connection,
  state,
  shortfalls,
  pending,
}: {
  readonly connection: NamedConnection;
  readonly state: AppState;
  readonly shortfalls: readonly Shortfall[];
  readonly pending: readonly GitHubSettingsInstallation[];
}) {
  const { t } = useI18n();
  return (
    <>
      {state === "rejected" ? (
        <Text className="text-(color:--werft-tone-danger-fg)">
          {t("github.apps.rejected")}
        </Text>
      ) : (
        <>
          {state === "short" ? (
            <NeedBlock connection={connection} shortfalls={shortfalls} />
          ) : null}
          {pending.length > 0 ? (
            <PendingBlock connection={connection} pending={pending} />
          ) : null}
        </>
      )}
    </>
  );
}

function AppStateText({
  state,
  pending,
}: {
  readonly state: AppState;
  readonly pending: number;
}) {
  const { t } = useI18n();
  switch (state) {
    case "rejected":
      return (
        <StatusText status="failed">
          {t("github.apps.state.rejected")}
        </StatusText>
      );
    case "short":
      return (
        <StatusText status="wait">{t("github.apps.state.short")}</StatusText>
      );
    case "pending":
      return (
        <StatusText status="wait">
          {t("github.apps.state.pending", { count: pending })}
        </StatusText>
      );
    case "unknown":
      return (
        <StatusText status="idle">{t("github.apps.state.unknown")}</StatusText>
      );
    case "ok":
      return <StatusText status="done">{t("github.apps.state.ok")}</StatusText>;
  }
}

/** Permissions wider than the role's guidance: one badge, the names behind it. */
function WideBadge({ connection }: { readonly connection: NamedConnection }) {
  const { t } = useI18n();
  const wide = githubAppWarnings(connection.role, connection.permissions);
  if (wide.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Badge asChild variant="gray">
          <button type="button">{t("github.apps.wide")}</button>
        </Badge>
      </PopoverTrigger>
      <PopoverContent>
        {t("github.apps.wideBody", {
          list: wide
            .map(
              (item) =>
                `${permissionName(t, item.permission)} ${t(`github.permissions.level.${item.level}`)}`,
            )
            .join(", "),
        })}
      </PopoverContent>
    </Popover>
  );
}

const noteButton = "h-auto min-h-7 whitespace-normal text-link";

/** What the App lacks for the features on, where to add it, and a note for its owner. */
function NeedBlock({
  connection,
  shortfalls,
}: {
  readonly connection: NamedConnection;
  readonly shortfalls: readonly Shortfall[];
}) {
  const { t } = useI18n();
  const need = permissionsText(t, neededFor(shortfalls));
  const features = shortfalls.map((item) => featureName(t, item.feature));
  const url = permissionsUrl(connection);
  const note = t("github.apps.ownerNote", {
    name: connection.name,
    permissions: need,
    url: url ?? connection.html_url,
  });
  return (
    <div className="flex flex-col gap-2">
      <Text className="text-(color:--werft-tone-caution-fg)">
        {t("github.apps.need", {
          features: features.join(", "),
          permissions: need,
        })}
      </Text>
      <div className="flex flex-wrap items-center gap-2">
        {url ? (
          <ExternalButton href={url} text={t("github.apps.addPermissions")} />
        ) : null}
        <CopyButton
          value={note}
          variant="ghost"
          size="sm"
          className={noteButton}
          icon="none"
          label={t("github.apps.copyOwnerNote")}
          copiedLabel={t("github.copied")}
        />
      </div>
    </div>
  );
}

/** `pull_request_review` as GitHub's own list of events writes it. */
const eventName = (event: string) =>
  `${event.charAt(0).toUpperCase()}${event.slice(1)}`.replaceAll("_", " ");

/**
 * What would bring the reviews and checks of an agent's pull request here at
 * once. It works without, only later, so it is no warning. `linked`: the
 * note above already links to where it is added.
 */
function FollowBlock({
  connection,
  webhook,
  linked,
}: {
  readonly connection: NamedConnection;
  readonly webhook: boolean;
  readonly linked: boolean;
}) {
  const { t } = useI18n();
  const lacks = followShortfall(connection, webhook);
  if (lacks === null) return null;
  const url = permissionsUrl(connection);
  const permissions = permissionsText(t, lacks.permissions);
  const list = [
    permissions === "" ? null : t("github.follow.permissions", { permissions }),
    lacks.events.length === 0
      ? null
      : t("github.follow.events", {
          events: lacks.events.map(eventName).join(", "),
        }),
  ].filter((part) => part !== null);
  return (
    <div className="flex flex-col gap-2">
      <Text variant="sub">{t("github.follow.need")}</Text>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {list.map((part) => (
          <li key={part}>
            <Text as="span" variant="sub">
              {part}
            </Text>
          </li>
        ))}
      </ul>
      {url && !linked ? (
        <div>
          <ExternalButton href={url} text={t("github.follow.add")} />
        </div>
      ) : null}
    </div>
  );
}

/** Installations that have not approved what the App asks for yet. */
function PendingBlock({
  connection,
  pending,
}: {
  readonly connection: NamedConnection;
  readonly pending: readonly GitHubSettingsInstallation[];
}) {
  const { t } = useI18n();
  const missing = new Set(
    pending.flatMap((installation) =>
      unapproved(installation, connection.permissions),
    ),
  );
  const asked = Object.fromEntries(
    [...missing].sort().map((name) => [name, connection.permissions?.[name]]),
  );
  const permissions =
    missing.size > 0
      ? permissionsText(t, asked as Record<string, "read" | "write" | "admin">)
      : t("github.apps.pendingSome");
  const accounts = pending.map((installation) => installation.account);
  const note = t("github.apps.installNote", {
    name: connection.name,
    permissions,
    lines: pending
      .map(
        (installation) =>
          `- ${installation.account}: ${installation.detail?.html_url ?? GITHUB_WEB}`,
      )
      .join("\n"),
  });
  return (
    <div className="flex flex-col gap-2">
      <Text className="text-(color:--werft-tone-caution-fg)">
        {t("github.apps.pendingLine", {
          accounts: accounts.join(", "),
          permissions,
        })}
      </Text>
      <CopyButton
        value={note}
        variant="ghost"
        size="sm"
        className={cn(noteButton, "w-fit")}
        icon="none"
        label={t("github.apps.copyInstallNote")}
        copiedLabel={t("github.copied")}
      />
    </div>
  );
}

function ExternalButton({
  href,
  text,
}: {
  readonly href: string;
  readonly text: string;
}) {
  const { t } = useI18n();
  return (
    <Button asChild variant="outline" size="sm">
      <Link
        href={href}
        target="_blank"
        newTabLabel={t("github.newTab")}
        className="text-foreground hover:no-underline"
      >
        {text}
        <ArrowUpRight aria-hidden="true" className="size-3.5" />
      </Link>
    </Button>
  );
}

/** Disconnecting an App, with what goes with it read first. */
const otherAuthors = (
  connections: readonly NamedConnection[],
  connection: NamedConnection | null,
) =>
  connections.filter(
    (held) =>
      held.role === "author" &&
      held.connection_id !== connection?.connection_id,
  );

function RemoveApp({
  connection,
  connections,
  onClose,
  onOutcome,
  onRemoved,
}: {
  readonly connection: NamedConnection | null;
  readonly connections: readonly NamedConnection[];
  readonly onClose: () => void;
  readonly onOutcome: OnOutcome;
  readonly onRemoved: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const id = connection?.connection_id ?? "";
  const usage = useQuery({
    queryKey: [...appsKey(client, workspaceId), id, "usage"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/github-apps/{role}", {
          params: { path: { id: workspaceId, role: id } },
        }),
      ),
    enabled: connection !== null && workspaceId !== "",
    gcTime: 0,
    // Reopening the dialog reads it again; meanwhile removal stays blocked.
    retry: false,
  });
  const remove = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/workspaces/{id}/github-apps/{role}", {
          params: { path: { id: workspaceId, role: id } },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async () => {
      const name = connection?.name ?? "";
      onClose();
      onOutcome({ kind: "notice", text: t("github.apps.removed", { name }) });
      await onRemoved();
    },
    onError: (error) => {
      onClose();
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      });
    },
  });
  const read = usage.data?.usage;
  // People link accounts with it while another author App exists: the
  // server refuses until linking moves to that one.
  const held =
    read?.user_link === true &&
    otherAuthors(connections, connection).length > 0;
  const consequence: ReactNode = usage.isPending ? (
    <Skeleton width="80%" label={t("status.loading.title")} />
  ) : usage.isError ? (
    t("github.apps.removeUsageFailed")
  ) : held ? (
    t("github.apps.removeHeld")
  ) : read ? (
    <>
      {t("github.apps.removeUsage", {
        pinned: read.pinned_repository_count,
        // At least none says nothing: then only that the count is not whole.
        agents: t(
          read.agent_count_exact
            ? "github.apps.removeAgents.exact"
            : read.agent_count > 0
              ? "github.apps.removeAgents.atLeast"
              : "github.apps.removeAgents.unknown",
          { count: read.agent_count },
        ),
        sessions: read.active_session_count,
      })}
      {read.user_link ? ` ${t("github.apps.removeUserLink")}` : ""}{" "}
      {t("github.apps.removeHint")}
    </>
  ) : (
    t("github.apps.removeHint")
  );
  return (
    <ConfirmDialog
      open={connection !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("github.apps.removeTitle")}
      target={connection?.name}
      consequence={consequence}
      confirmLabel={t("github.apps.remove")}
      cancelLabel={t("common.cancel")}
      tone="danger"
      busy={remove.isPending}
      confirmDisabled={held || usage.isPending || usage.isError}
      onConfirm={() => {
        if (!remove.isPending) remove.mutate();
      }}
    />
  );
}

type Row = {
  readonly connection: NamedConnection;
  readonly installation: GitHubSettingsInstallation;
};

/** One row an installation (an account × an App), the account first. */
function Installations({
  connections,
  onOutcome,
}: {
  readonly connections: readonly NamedConnection[];
  readonly onOutcome: OnOutcome;
}) {
  const { t, locale } = useI18n();
  const rows: Row[] = connections
    .flatMap((connection) =>
      connection.installations.map((installation) => ({
        connection,
        installation,
      })),
    )
    .sort(
      (a, b) =>
        a.installation.account.localeCompare(b.installation.account) ||
        a.connection.name.localeCompare(b.connection.name),
    );
  const readAt = connections
    .map((connection) => connection.installations_read_at)
    .filter((at): at is string => at !== null)
    .sort()[0];
  const addAccount = (
    <AddAccount connections={connections} onOutcome={onOutcome} />
  );
  const section = (body: ReactNode) => (
    <SettingsSection
      {...sectionTarget("github-installations")}
      titleAs="h3"
      title={t("github.table.title")}
      description={t("github.table.hint")}
      actions={rows.length > 0 ? addAccount : null}
    >
      {body}
    </SettingsSection>
  );
  if (rows.length === 0) {
    // No list yet: the call to action lives in the empty box.
    return section(
      <EmptyState
        framed
        size="sm"
        title={t("github.table.empty")}
        action={addAccount}
      />,
    );
  }

  const type = (installation: GitHubSettingsInstallation) =>
    t(`github.table.type.${installation.account_type}`);
  const repos = (installation: GitHubSettingsInstallation) => {
    const detail = installation.detail;
    if (!detail) return "";
    const count = detail.repository_count;
    return detail.repository_selection === "all"
      ? count === null
        ? t("github.table.reposAllUnknown")
        : t("github.table.reposAll", { count })
      : count === null
        ? t("github.table.reposSelectedUnknown")
        : t("github.table.reposSelected", { count });
  };
  const connectedBy = (installation: GitHubSettingsInstallation) => {
    const connected = installation.detail?.connected;
    if (connected) {
      const at = dateOf(connected.at, locale);
      return connected.by
        ? `${connected.by.display_name} · ${at}`
        : t("github.table.connectedAt", { at });
    }
    const created = installation.detail?.created_at;
    return created
      ? t("github.table.installedAt", { at: dateOf(created, locale) })
      : "—";
  };

  const named = ({ installation }: Row) => !!installation.detail?.connected?.by;

  return section(
    <div className="flex flex-col gap-2">
      <TableContainer label={t("github.table.label")} framed>
        <Table aria-label={t("github.table.label")} stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={1.2}>
                {t("github.table.name")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="nowrap">
                {t("github.table.type")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="numeric">
                {t("github.table.repositories")}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {t("github.table.app")}
              </TableHead>
              <TableHead scope="col" ratio={1.2}>
                {t(
                  rows.every(named)
                    ? "github.table.connectedBy"
                    : "github.table.connected",
                )}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="nowrap">
                {t("github.table.status")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="actions">
                <span className="sr-only">{t("github.table.menu")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const { connection, installation } = row;
              const label = `${installation.account} · ${connection.name}`;
              return (
                <TableRow
                  key={`${connection.connection_id}:${installation.id}`}
                >
                  <TableCell
                    role="rowheader"
                    className="whitespace-normal py-2 md:h-14"
                    summary={
                      <TableFacts
                        facts={[
                          <InstallationState
                            key="state"
                            installation={installation}
                          />,
                          type(installation),
                          repos(installation),
                          connection.name,
                          named(row)
                            ? t("github.table.connectedLine", {
                                by: connectedBy(installation),
                              })
                            : connectedBy(installation),
                        ]}
                      />
                    }
                  >
                    <Text as="span" weight="medium" truncate>
                      {installation.account}
                    </Text>
                  </TableCell>
                  <TableCell variant="nowrap">
                    <Text as="span" variant="sub">
                      {type(installation)}
                    </Text>
                  </TableCell>
                  <TableCell variant="numeric">{repos(installation)}</TableCell>
                  <TableCell>{connection.name}</TableCell>
                  <TableCell>{connectedBy(installation)}</TableCell>
                  <TableCell variant="nowrap">
                    <InstallationState installation={installation} />
                  </TableCell>
                  <TableCell variant="actions" keepOnPhone>
                    {installation.detail?.html_url ? (
                      <RowMenu
                        label={t("github.table.rowMenu", { name: label })}
                      >
                        {(close) => (
                          <RowMenuLink
                            href={installation.detail?.html_url ?? GITHUB_WEB}
                            newTabLabel={t("github.newTab")}
                            onSelect={close}
                          >
                            {t(
                              installation.status === "approval_pending"
                                ? "github.table.approve"
                                : "github.table.manage",
                            )}
                          </RowMenuLink>
                        )}
                      </RowMenu>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      {readAt ? (
        <Text variant="meta">
          {t("github.table.readAt")} ·{" "}
          <RelativeTime value={readAt} locale={locale} />
        </Text>
      ) : null}
    </div>,
  );
}

const INSTALLATION_DOT = {
  active: "done",
  approval_pending: "wait",
  suspended: "idle",
  unknown: "idle",
} as const;

function InstallationState({
  installation,
}: {
  readonly installation: GitHubSettingsInstallation;
}) {
  const { t } = useI18n();
  return (
    <StatusText status={INSTALLATION_DOT[installation.status]}>
      {t(`github.table.state.${installation.status}`)}
    </StatusText>
  );
}

/** Apart from the installations: here even once every one of them is gone. */
function Repositories({
  connections,
  onOpen,
}: {
  readonly connections: readonly NamedConnection[];
  readonly onOpen: (from: HTMLElement) => void;
}) {
  const { t, locale } = useI18n();
  const list = useRepositoryPage(defaultInstallation(connections), 1);
  return (
    <SettingsSection
      {...sectionTarget("github-repositories")}
      titleAs="h3"
      title={t("github.repos.title")}
      description={t("github.repos.hint")}
      actions={
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          onClick={(event) => onOpen(event.currentTarget)}
        >
          {t("github.repos.manage")}
        </Button>
      }
    >
      {list.isPending ? (
        <Skeleton width="60%" label={t("status.loading.title")} />
      ) : installationRequired(list.error) ? (
        <Text variant="sub">{t("github.repo.pickNoInstallation")}</Text>
      ) : list.isError ? (
        <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.catalog.length === 0 ? (
        <EmptyState framed size="sm" title={t("github.repos.empty")} />
      ) : (
        <TableContainer label={t("github.repos.title")} framed>
          <Table aria-label={t("github.repos.title")} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={1.4}>
                  {t("github.sheet.col.repository")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("usingAgents.title")}
                </TableHead>
                <TableHead scope="col" ratio={0} variant="nowrap">
                  {t("github.repos.lastUsed")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.catalog.map((row) => {
                // An older server sends no time at all: that is not "never".
                const lastUsed = row.last_used_at ? (
                  <TableTime value={row.last_used_at} locale={locale} />
                ) : row.last_used_at === null ? (
                  t("github.repos.neverUsed")
                ) : null;
                return (
                  <TableRow key={row.id}>
                    <TableCell
                      summary={
                        <>
                          {row.agents?.length === 0
                            ? t("usingAgents.none")
                            : row.agents?.map((agent) => agent.name).join(", ")}
                          {lastUsed ? (
                            <>
                              <SummaryDot />
                              {t("github.repos.lastUsed")} {lastUsed}
                            </>
                          ) : null}
                        </>
                      }
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Text as="span" truncate title={row.full_name}>
                          {row.full_name}
                        </Text>
                        {row.installed === false ? (
                          <Badge variant="amber">
                            {t("github.sheet.outsideBadge")}
                          </Badge>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell>
                      <AgentNames agents={row.agents} />
                    </TableCell>
                    <TableCell variant="nowrap">{lastUsed}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </SettingsSection>
  );
}
