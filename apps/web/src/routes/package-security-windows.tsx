import {
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  focusBack,
  formatTableDateTime,
  RefusalNote,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { agentSummariesQuery, memberSummariesQuery } from "../api/queries.ts";
import { refusalText, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import {
  blockQuery,
  installQuery,
  type PackageAlert,
  type PackageBlock,
  type PackageInstall,
  type PackageSessions,
  packageSecurityKey,
  refusedVersionOf,
} from "./package-security-data.ts";
import {
  BlockState,
  blockReason,
  dateOf,
  MaliciousBadge,
  PackageName,
  registryName,
} from "./package-security-words.tsx";

const ALLOWED_FOR_MS = 7 * 86_400_000;

/**
 * What a row opens. What follows from it (a confirmation, the settings of
 * automatic updates) takes its place in the same window, so `step` names what
 * is in it now and the keyboard goes to the top of each.
 */
export function PackageWindow({
  step,
  onClose,
  children,
}: {
  readonly step: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  // The row that opened it, still focused as it first draws.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const content = useRef<HTMLDivElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    content.current?.focus({ preventScroll: true });
  }, [step]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        ref={content}
        tabIndex={-1}
        aria-describedby={undefined}
        // A line cut short counts at its whole width in an `auto` column.
        className="max-h-[85vh] grid-cols-[minmax(0,1fr)] overflow-y-auto p-6 outline-none sm:max-w-140"
        onCloseAutoFocus={focusBack(opener)}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function WindowTitle({
  badge,
  children,
}: {
  readonly badge?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <DialogHeader>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <DialogTitle className="min-w-0 text-part [overflow-wrap:anywhere]">
          {children}
        </DialogTitle>
        {badge}
      </div>
    </DialogHeader>
  );
}

type Fact = readonly [name: string, value: ReactNode];

/** Named facts, a line under each. */
export function Facts({ items }: { readonly items: readonly Fact[] }) {
  return (
    <dl className="m-0 flex flex-col text-control">
      {items.map(([name, value]) => (
        <div
          key={name}
          className="grid min-h-11 grid-cols-[--spacing(26)_minmax(0,1fr)] items-center gap-3 border-b py-1"
        >
          <dt className="text-subtle-foreground">{name}</dt>
          <dd className="m-0 min-w-0 [overflow-wrap:anywhere] max-lg:[&_a]:-my-1 max-lg:[&_a]:inline-flex max-lg:[&_a]:min-h-11 max-lg:[&_a]:items-center">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A named list, a line under each: what it is on the left, more on the right. */
export function Lines({
  title,
  items,
}: {
  readonly title: string;
  readonly items: readonly {
    readonly key: string;
    readonly what: ReactNode;
    readonly more: ReactNode;
  }[];
}) {
  return (
    <section className="flex flex-col gap-1 text-control">
      <h3 className="m-0 font-medium text-control">{title}</h3>
      {items.length === 0 ? null : (
        <ul className="m-0 max-h-66 list-none overflow-y-auto p-0">
          {items.map(({ key, what, more }) => (
            <li
              key={key}
              className="flex min-h-11 items-center justify-between gap-3 border-b py-1 max-lg:[&_a]:inline-flex max-lg:[&_a]:min-h-11 max-lg:[&_a]:items-center"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 [overflow-wrap:anywhere]">
                {what}
              </span>
              <span className="max-w-1/2 flex-none text-right">{more}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export const advisoryUrl = (id: string) =>
  id.startsWith("GHSA-")
    ? `https://github.com/advisories/${encodeURIComponent(id)}`
    : `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;

export function OutsideLink({
  href,
  title,
  children,
}: {
  readonly href: string;
  readonly title?: string;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <TextLink
      href={href}
      title={title}
      target="_blank"
      underline="hover"
      className="max-w-full font-normal"
      newTabLabel={` (${t("packageSecurity.newTab")})`}
    >
      {children}
    </TextLink>
  );
}

/** The sessions the reader may see, and only how many more there are. */
function Sessions({ of }: { readonly of: PackageSessions }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const ids = [
    ...new Set(
      of.sessions.flatMap(({ agent_id: id }) => (id === null ? [] : [id])),
    ),
  ];
  const agents = useQuery({
    ...agentSummariesQuery(client, ids),
    enabled: ids.length > 0,
  });
  const nameOf = new Map(
    (agents.data?.items ?? []).map((agent) => [agent.id, agent.name]),
  );
  const total = of.session_count + of.hidden_session_count;
  if (total === 0) return null;
  const count = new Intl.NumberFormat(locale);
  return (
    <div className="flex flex-col gap-3">
      <Lines
        title={t("packageSecurity.sessions", { count: count.format(total) })}
        items={of.sessions.map((session) => ({
          key: session.session_id,
          what: (
            <>
              <TextLink asChild className="font-normal">
                <Link to="/sessions/$id" params={{ id: session.session_id }}>
                  {session.title ?? t("packageSecurity.untitled")}
                </Link>
              </TextLink>
              <span className="text-subtle-foreground">
                {session.agent_id === null
                  ? null
                  : nameOf.get(session.agent_id)}
              </span>
            </>
          ),
          more: (
            <span className="whitespace-nowrap text-subtle-foreground">
              {formatTableDateTime(session.at, locale, {
                now: Date.now(),
                dateAlone: true,
              })}
            </span>
          ),
        }))}
      />
      {of.session_count > of.sessions.length ? (
        <Text variant="sub">
          {t("packageSecurity.latest", { count: of.sessions.length })}
        </Text>
      ) : null}
      {of.hidden_session_count > 0 ? (
        <Text variant="sub">
          {t("packageSecurity.hidden", {
            count: count.format(of.hidden_session_count),
          })}
        </Text>
      ) : null}
    </div>
  );
}

/** What is read as the window opens; the row's own facts stand above it. */
export function Reading<T>({
  query,
  children,
}: {
  readonly query: UseQueryResult<T>;
  readonly children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  return query.error ? (
    <LoadFailure error={query.error} onRetry={() => void query.refetch()} />
  ) : (
    <StatusScreen kind="loading" />
  );
}

export function CloseButton() {
  const { t } = useI18n();
  return (
    <DialogClose asChild>
      <Button type="button" variant="outline">
        {t("common.close")}
      </Button>
    </DialogClose>
  );
}

function InstallFacts({ row }: { readonly row: PackageInstall }) {
  const { t, locale } = useI18n();
  return (
    <>
      <WindowTitle badge={row.advisory_id === null ? null : <MaliciousBadge />}>
        <PackageName name={row.name} version={row.version} />
      </WindowTitle>
      <Facts
        items={[
          [t("packageSecurity.column.registry"), registryName(row.registry)],
          [
            t("packageSecurity.column.installedAt"),
            formatTableDateTime(row.installed_at, locale, { now: Date.now() }),
          ],
          ...sourceOf(t, row.advisory_id),
        ]}
      />
    </>
  );
}

/** What says a version is malicious, where something does. */
const sourceOf = (t: Translate, id: string | null): readonly Fact[] =>
  id === null
    ? []
    : [
        [
          t("packageSecurity.source"),
          <OutsideLink key="source" href={advisoryUrl(id)}>
            {id.startsWith("MAL-") ? `OpenSSF ${id}` : id}
          </OutsideLink>,
        ],
      ];

export function InstallWindow({
  row,
  onClose,
}: {
  readonly row: PackageInstall;
  readonly onClose: () => void;
}) {
  const { client } = useWerft();
  const detail = useQuery(installQuery(client, row));
  return (
    <PackageWindow step="facts" onClose={onClose}>
      <InstallFacts row={detail.data ?? row} />
      <Reading query={detail}>{(data) => <Sessions of={data} />}</Reading>
      <DialogFooter>
        <CloseButton />
      </DialogFooter>
    </PackageWindow>
  );
}

/** The sessions that took what was found to be malicious; the alert has them. */
export function AlertSessionsWindow({
  alert,
  onClose,
}: {
  readonly alert: PackageAlert;
  readonly onClose: () => void;
}) {
  return (
    <PackageWindow step="facts" onClose={onClose}>
      <InstallFacts row={alert} />
      <Sessions of={alert} />
      <DialogFooter>
        <CloseButton />
      </DialogFooter>
    </PackageWindow>
  );
}

/** A refused version: why, whose sessions asked, and letting it in. */
export function BlockWindow({
  row: listed,
  onClose,
}: {
  readonly row: PackageBlock;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [asking, setAsking] = useState(false);
  const detail = useQuery(blockQuery(client, listed));
  const row = detail.data ?? listed;
  const { allowance } = row;
  const allowedBy = allowance === null ? [] : [allowance.created_by];
  const people = useQuery({
    ...memberSummariesQuery(client, allowedBy),
    enabled: allowedBy.length > 0,
  });
  const change = useMutation<unknown, ApiError, "allow" | "disallow">({
    mutationFn: (what) =>
      what === "allow"
        ? unwrap(
            client.POST("/v1/workspace/package-security/allowances", {
              body: refusedVersionOf(row),
            }),
          )
        : unwrap(
            client.DELETE("/v1/workspace/package-security/allowances/{id}", {
              params: { path: { id: allowance?.id ?? "" } },
            }),
          ),
    // The window says how it stands now before it takes another press.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: packageSecurityKey(client) }),
    onSuccess: () => setAsking(false),
  });
  const malware = row.reason === "known_malware";
  const refusal = change.error ? (
    <RefusalNote>
      {refusalText(t, change.error, "workspace.manage", role)}
    </RefusalNote>
  ) : null;
  const working = change.isPending && t("common.working");
  const allowWords = t(
    malware ? "packageSecurity.allowWeek" : "packageSecurity.allow",
  );
  return (
    <PackageWindow step={asking ? "allow" : "facts"} onClose={onClose}>
      {asking ? (
        <>
          <WindowTitle>
            {t(
              malware
                ? "packageSecurity.allowWeekTitle"
                : "packageSecurity.allowTitle",
            )}
          </WindowTitle>
          <div className="flex flex-col gap-2 text-control">
            <p className="m-0 font-medium">
              <PackageName name={row.name} version={row.version} />
            </p>
            <Text variant="sub">
              {malware
                ? t("packageSecurity.allowWeekText", {
                    date: dateOf(Date.now() + ALLOWED_FOR_MS, locale),
                  })
                : t("packageSecurity.allowText")}
            </Text>
          </div>
          {refusal}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={change.isPending}
              onClick={() => {
                change.reset();
                setAsking(false);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              busy={working}
              onClick={() => change.mutate("allow")}
            >
              {allowWords}
            </Button>
          </DialogFooter>
        </>
      ) : (
        <>
          <WindowTitle badge={malware ? <MaliciousBadge /> : null}>
            <PackageName name={row.name} version={row.version} />
          </WindowTitle>
          <Facts
            items={[
              [
                t("packageSecurity.column.state"),
                <BlockState key="state" row={row} />,
              ],
              ...(allowance === null
                ? []
                : [
                    [
                      t("packageSecurity.allowedBy"),
                      [
                        people.data?.items.find(
                          (person) => person.user_id === allowance.created_by,
                        )?.display_name,
                        formatTableDateTime(allowance.created_at, locale, {
                          now: Date.now(),
                        }),
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    ] as const,
                  ]),
              [t("packageSecurity.column.reason"), blockReason(t, locale, row)],
              [
                t("packageSecurity.column.blockedAt"),
                formatTableDateTime(row.blocked_at, locale, {
                  now: Date.now(),
                }),
              ],
              ...sourceOf(t, row.advisory_id),
            ]}
          />
          <Reading query={detail}>{(data) => <Sessions of={data} />}</Reading>
          {malware && allowance === null ? (
            <Text variant="sub">{t("packageSecurity.onlyIfWrong")}</Text>
          ) : null}
          {refusal}
          <DialogFooter>
            <CloseButton />
            <Button
              type="button"
              variant="outline"
              disabled={detail.data === undefined}
              busy={working}
              onClick={() => {
                change.reset();
                if (allowance === null) setAsking(true);
                else change.mutate("disallow");
              }}
            >
              {allowance === null ? allowWords : t("packageSecurity.disallow")}
            </Button>
          </DialogFooter>
        </>
      )}
    </PackageWindow>
  );
}
