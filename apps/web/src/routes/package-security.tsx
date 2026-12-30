import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConfirmDialog,
  cn,
  EmptyState,
  Page,
  RefusalNote,
  SearchInput,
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
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import {
  CursorListFailure,
  ListFrame,
  ListPagination,
  useCursorPage,
  useListFrom,
} from "../components/list-pages.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { TABLE_ROW_LINK } from "../components/row-link.ts";
import { ScreenTabs } from "../components/screen-tabs.tsx";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { SelectFilter } from "../components/select-filter.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import {
  type BlocksFilter,
  blockPagesQuery,
  installPagesQuery,
  type PackageAlert,
  type PackageBlock,
  type PackageInstall,
  packageAlertsQuery,
  packageSecurityKey,
  type RepositoryUpdate,
  type UpdatesFilter,
  updatePagesQuery,
} from "./package-security-data.ts";
import { DependabotNotes } from "./package-security-dependabot.tsx";
import {
  AlertSessionsWindow,
  BlockWindow,
  InstallWindow,
} from "./package-security-windows.tsx";
import {
  automaticWords,
  BlockState,
  blockReason,
  dateOf,
  MaliciousBadge,
  PackageName,
  registryName,
  UpdateState,
  versionChange,
  WorstBadge,
} from "./package-security-words.tsx";
import { RepositoryWindow } from "./package-updates-window.tsx";

type Path =
  | "/package-security"
  | "/package-security/blocked"
  | "/package-security/installed";

/** The page's name, what was found to be malicious, and its three tabs. */
function PackageSecurityPage({
  current,
  children,
}: {
  readonly current: Path;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  if (!useHasPermission("workspace.manage"))
    return <StatusScreen kind="not-found" />;
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page title={t("packageSecurity.nav")}>
        <Alerts />
        <SecurityTabs current={current} />
        {children}
      </Page>
    </ToastProvider>
  );
}

function SecurityTabs({ current }: { readonly current: Path }) {
  const { client } = useWerft();
  const pending = useInfiniteQuery(updatePagesQuery(client, undefined)).data
    ?.pages[0]?.pending_count;
  return (
    <ScreenTabs
      label="packageSecurity.nav"
      current={current}
      tabs={[
        {
          to: "/package-security",
          label: "packageSecurity.tabs.updates",
          count: pending || undefined,
        },
        {
          to: "/package-security/blocked",
          label: "packageSecurity.tabs.blocks",
        },
        {
          to: "/package-security/installed",
          label: "packageSecurity.tabs.installs",
        },
      ]}
    />
  );
}

/** Each version taken that was found to be malicious, until it is dealt with. */
function Alerts() {
  const { t } = useI18n();
  const { client } = useWerft();
  const alerts = useQuery(packageAlertsQuery(client));
  // What was found must not go unsaid because the read failed.
  if (alerts.error)
    return (
      <LoadFailure
        kept
        error={alerts.error}
        onRetry={() => void alerts.refetch()}
      />
    );
  if (!alerts.data?.items.length) return null;
  return (
    <section
      aria-label={t("packageSecurity.alert.label")}
      className="flex flex-col gap-2"
    >
      {alerts.data.items.map((alert) => (
        <AlertBanner key={alert.id} alert={alert} />
      ))}
    </section>
  );
}

function AlertBanner({ alert }: { readonly alert: PackageAlert }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [open, setOpen] = useState<"sessions" | "resolve" | null>(null);
  const resolve = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/workspace/package-security/alerts/{id}/resolution", {
          params: { path: { id: alert.id } },
        }),
      ),
    // Another owner may have dealt with it meanwhile: read again either way.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: packageSecurityKey(client) }),
  });
  const count = alert.session_count + alert.hidden_session_count;
  return (
    <>
      <Alert
        icon={null}
        className="border-(color:--werft-tone-danger-border) bg-card"
      >
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex min-w-0 grow basis-80 flex-col gap-0.5">
            <AlertTitle className="font-semibold text-control">
              {t("packageSecurity.alert.title")}
            </AlertTitle>
            <AlertDescription className="text-control text-foreground">
              {count === 0
                ? t("packageSecurity.alert.textNoSession")
                : t("packageSecurity.alert.text", { count })}
            </AlertDescription>
            <AlertDescription>
              {[
                `${alert.name} ${alert.version}`,
                t("packageSecurity.alert.installed", {
                  date: dateOf(alert.installed_at, locale),
                }),
                t("packageSecurity.alert.found", {
                  date: dateOf(alert.created_at, locale),
                }),
              ].join(" · ")}
            </AlertDescription>
          </div>
          <div className="flex gap-2 max-md:w-full max-md:*:flex-1">
            {count === 0 ? null : (
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen("sessions")}
              >
                {t("packageSecurity.alert.show", { count })}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen("resolve")}
            >
              {t("packageSecurity.alert.done")}
            </Button>
          </div>
        </div>
      </Alert>
      {open === "sessions" ? (
        <AlertSessionsWindow alert={alert} onClose={() => setOpen(null)} />
      ) : null}
      <ConfirmDialog
        open={open === "resolve"}
        onOpenChange={(next) => {
          if (next || resolve.isPending) return;
          setOpen(null);
          resolve.reset();
        }}
        title={t("packageSecurity.alert.doneTitle")}
        consequence={t("packageSecurity.alert.doneText")}
        target={`${alert.name} ${alert.version}`}
        confirmLabel={t("packageSecurity.alert.done")}
        cancelLabel={t("common.cancel")}
        cancelVariant="outline"
        busy={resolve.isPending}
        busyLabel={t("common.working")}
        onConfirm={() => resolve.mutate()}
        // The banner goes away with its buttons.
        fallbackFocus={() => document.querySelector("main")}
      >
        {resolve.error && resolve.error.code !== "NOT_FOUND" ? (
          <RefusalNote>
            {refusalText(t, resolve.error, "workspace.manage", role)}
          </RefusalNote>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

/** One line of any of the three lists. Only the whole row is pressed. */
interface Row {
  readonly key: string;
  readonly name: string;
  readonly version?: string;
  readonly badge: ReactNode;
  readonly about: ReactNode;
  readonly when: ReactNode;
  readonly end: ReactNode;
  /** What stands under the name on a phone. */
  readonly facts: readonly ReactNode[];
}

// The same four columns in every tab, so that they stand still as it changes.
const COLUMNS =
  "md:[&_col]:w-[18%]! md:[&_col:nth-child(1)]:w-[30%]! md:[&_col:nth-child(2)]:w-[34%]! md:max-lg:[&_col:nth-child(2)]:w-[27%]! md:max-lg:[&_col:nth-child(4)]:w-[25%]!";

function PackageList<T>({
  list,
  empty,
  heads,
  label,
  rowOf,
  Window,
}: {
  readonly list: UseInfiniteQueryResult<
    InfiniteData<{ readonly items: readonly T[] }>
  >;
  readonly empty: string;
  readonly heads: readonly MessageKey[];
  readonly label: MessageKey;
  readonly rowOf: (item: T) => Row;
  /** What a row opens. */
  readonly Window: (props: {
    readonly row: T;
    readonly onClose: () => void;
  }) => ReactNode;
}) {
  const { t } = useI18n();
  const [from, goTo] = useListFrom();
  const [opened, setOpened] = useState<T | null>(null);
  const listed = useCursorPage({ list, from, goTo });
  if (list.isPending) return <StatusScreen kind="loading" />;
  if (list.error && !list.data?.pages.some((page) => page.items.length > 0))
    return (
      <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
    );
  return (
    <ListFrame list={listed}>
      {listed.items.length === 0 ? (
        <EmptyState title={empty} />
      ) : (
        <TableContainer label={t(label)}>
          <Table aria-label={t(label)} stackOnPhone className={COLUMNS}>
            <TableHeader>
              <TableRow>
                {heads.map((head) => (
                  <TableHead key={head} scope="col">
                    {t(head)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed.items.map((item) => {
                const row = rowOf(item);
                return (
                  <TableRow key={row.key} className="relative cursor-pointer">
                    <TableCell summary={<TableFacts facts={row.facts} />}>
                      <span className="flex min-w-0 items-center gap-2">
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          className={cn(
                            "min-w-0 cursor-pointer truncate text-left font-medium text-foreground underline-offset-2 hover:underline",
                            TABLE_ROW_LINK,
                          )}
                          onClick={() => setOpened(item)}
                        >
                          <PackageName name={row.name} version={row.version} />
                        </button>
                        {row.badge}
                      </span>
                    </TableCell>
                    <TableCell>{row.about}</TableCell>
                    <TableCell className="text-subtle-foreground">
                      {row.when}
                    </TableCell>
                    <TableCell className="whitespace-normal md:py-2">
                      {row.end}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <CursorListFailure list={list} />
      <ListPagination list={listed} />
      {opened === null ? null : (
        <Window row={opened} onClose={() => setOpened(null)} />
      )}
    </ListFrame>
  );
}

/** What narrows the list, and the list under it. */
function Tab({
  filter,
  children,
}: {
  readonly filter: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div
        data-slot="list-toolbar"
        className="flex flex-wrap items-center gap-2.5 max-md:*:w-full max-md:*:max-w-none max-md:[&_[data-slot=native-select-wrapper]]:w-full"
      >
        {filter}
      </div>
      {children}
    </div>
  );
}

/** What a list is narrowed to, "" for nothing; a new choice opens its first page. */
function useFilter<const V extends string>(
  values: readonly V[],
): readonly [V | "", (value: string) => void] {
  const [from, goTo] = useListFrom();
  const [value, setValue] = useState<V | "">("");
  return [
    value,
    (next) => {
      setValue(values.find((one) => one === next) ?? "");
      if (from > 1) goTo(1, { replace: true });
    },
  ];
}

export function PackageUpdatesScreen() {
  return (
    <PackageSecurityPage current="/package-security">
      <Updates />
    </PackageSecurityPage>
  );
}

function Updates() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [filter, setFilter] = useFilter<NonNullable<UpdatesFilter>>([
    "updates",
    "none",
  ]);
  const list = useInfiniteQuery(updatePagesQuery(client, filter || undefined));
  const latest = list.data?.pages[0];
  const hidden = latest?.hidden_session_count ?? 0;
  const rowOf = (row: RepositoryUpdate): Row => {
    const [first, ...others] = row.packages;
    const about =
      first === undefined ? null : (
        <>
          <PackageName name={first.name} version={versionChange(first)} />
          {others.length === 0
            ? null
            : ` ${t("packageSecurity.andMore", { count: others.length })}`}
        </>
      );
    const state = <UpdateState row={row} />;
    return {
      key: row.repository_id,
      name: row.name,
      badge: <WorstBadge row={row} />,
      about: about ?? <span className="text-subtle-foreground">—</span>,
      when: automaticWords(t, locale, row.automatic),
      end: state,
      facts: [state, about],
    };
  };
  return (
    <Tab
      filter={
        <SelectFilter
          label={t("packageSecurity.column.state")}
          value={filter}
          onChange={setFilter}
          options={[
            ["", t("packageSecurity.filter.all")],
            ["updates", t("packageSecurity.filter.updates")],
            ["none", t("packageSecurity.filter.none")],
          ]}
        />
      }
    >
      <PackageList
        list={list}
        empty={t("packageSecurity.empty.updates")}
        label="packageSecurity.tabs.updates"
        heads={[
          "packageSecurity.column.repository",
          "packageSecurity.column.package",
          "packageSecurity.column.automatic",
          "packageSecurity.column.state",
        ]}
        rowOf={rowOf}
        Window={RepositoryWindow}
      />
      {hidden > 0 ? (
        <Text variant="sub">
          {t("packageSecurity.hidden", { count: hidden })}
        </Text>
      ) : null}
      {latest ? <DependabotNotes reads={latest.dependabot} /> : null}
    </Tab>
  );
}

export function PackageBlocksScreen() {
  return (
    <PackageSecurityPage current="/package-security/blocked">
      <Blocks />
    </PackageSecurityPage>
  );
}

function Blocks() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [filter, setFilter] = useFilter<NonNullable<BlocksFilter>>([
    "known_malware",
    "release_too_new",
    "allowed",
  ]);
  const list = useInfiniteQuery(blockPagesQuery(client, filter || undefined));
  const rowOf = (row: PackageBlock): Row => {
    const reason = blockReason(t, locale, row);
    const state = <BlockState row={row} />;
    return {
      key: JSON.stringify([row.registry, row.name, row.version, row.reason]),
      name: row.name,
      version: row.version,
      badge: row.reason === "known_malware" ? <MaliciousBadge /> : null,
      about: reason,
      when: <TableTime value={row.blocked_at} locale={locale} dateAlone />,
      end: state,
      facts: [state, reason],
    };
  };
  return (
    <Tab
      filter={
        <SelectFilter
          label={t("packageSecurity.column.reason")}
          value={filter}
          onChange={setFilter}
          options={[
            ["", t("packageSecurity.filter.anyReason")],
            ["known_malware", t("packageSecurity.filter.malware")],
            ["release_too_new", t("packageSecurity.filter.tooNew")],
            ["allowed", t("packageSecurity.filter.allowed")],
          ]}
        />
      }
    >
      <PackageList
        list={list}
        empty={t(
          filter
            ? "packageSecurity.empty.filtered"
            : "packageSecurity.empty.blocks",
        )}
        label="packageSecurity.tabs.blocks"
        heads={[
          "packageSecurity.column.package",
          "packageSecurity.column.reason",
          "packageSecurity.column.blockedAt",
          "packageSecurity.column.state",
        ]}
        rowOf={rowOf}
        Window={BlockWindow}
      />
    </Tab>
  );
}

export function PackageInstallsScreen() {
  return (
    <PackageSecurityPage current="/package-security/installed">
      <Installs />
    </PackageSecurityPage>
  );
}

function Installs() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [from, goTo] = useListFrom();
  const [query, setQuery] = useState("");
  const q = useSearchTerm(query);
  const list = useInfiniteQuery(installPagesQuery(client, q));
  const count = new Intl.NumberFormat(locale);
  const rowOf = (row: PackageInstall): Row => {
    const when = (
      <TableTime value={row.installed_at} locale={locale} dateAlone />
    );
    const registry = registryName(row.registry);
    return {
      key: JSON.stringify([row.registry, row.name, row.version]),
      name: row.name,
      version: row.version,
      badge: row.advisory_id === null ? null : <MaliciousBadge />,
      about: registry,
      when,
      end: t("packageSecurity.count", {
        count: count.format(row.session_count),
      }),
      facts: [
        registry,
        t("packageSecurity.sessions", {
          count: count.format(row.session_count),
        }),
        when,
      ],
    };
  };
  return (
    <Tab
      filter={
        <SearchInput
          type="search"
          wrapperClassName="max-w-none flex-none sm:w-60"
          aria-label={t("packageSecurity.search")}
          placeholder={t("packageSecurity.search")}
          maxLength={SEARCH_MAX}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (from > 1) goTo(1, { replace: true });
          }}
        />
      }
    >
      <PackageList
        list={list}
        empty={t(
          q ? "packageSecurity.empty.search" : "packageSecurity.empty.installs",
        )}
        label="packageSecurity.tabs.installs"
        heads={[
          "packageSecurity.column.package",
          "packageSecurity.column.registry",
          "packageSecurity.column.installedAt",
          "packageSecurity.column.sessions",
        ]}
        rowOf={rowOf}
        Window={InstallWindow}
      />
    </Tab>
  );
}
