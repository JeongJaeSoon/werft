import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ApiError, unwrap } from "@werft-ai/client";
import type {
  AuditReadRequest,
  AuditReadResponse,
  AuditToolCallsResponse,
  ConversationAuditReadResponse,
  ListAuditTargetsResponse,
  ListMembersResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { sessionStateName, shortSessionId } from "@werft-ai/react/components";
import {
  Badge,
  Button,
  Code,
  CodeBlock,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  formatTimestamp,
  Input,
  LinkTab,
  LinkTabs,
  NativeSelect,
  Page,
  RefusalNote,
  RowList,
  SearchInput,
  SettingRow,
  SettingsSection,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Textarea,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  agentsQuery,
  memberSummariesQuery,
  queryKeys,
  scopedKey,
} from "../api/queries.ts";
import { useMe } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { NoPrimaryOwner } from "../components/no-primary-owner.tsx";
import { reasonCode } from "../components/refusal.ts";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import { sectionTarget } from "./section-target.ts";

type Category = NonNullable<AuditReadRequest["justification_category"]>;

export const CATEGORY = {
  security_incident: "auditView.category.security_incident",
  legal_request: "auditView.category.legal_request",
  subject_request: "auditView.category.subject_request",
  incident_support: "auditView.category.incident_support",
  other: "auditView.category.other",
} as const satisfies Record<Category, MessageKey>;

/** Sent with every page of a read. Held in memory only, never stored. */
type Reason = {
  readonly justification_category: Category;
  readonly justification: string;
  readonly justification_reference: string;
};

type TargetItem = ListAuditTargetsResponse["items"][number];
type Target = {
  readonly kind: "session" | "conversation";
  readonly id: string;
  /** The conversation's thread or topic; null for what was written in none. */
  readonly topic_id: string | null;
  /** What the dialog and the banner call it. */
  readonly label: MessageKey;
};
type Opened = Target & { readonly reason: Reason; readonly read: number };

export type AuditViewSearch = {
  /** Whose conversations are listed. */
  readonly person?: string;
  /** The session, thread or topic of theirs whose reason is asked at once. */
  readonly ask?: string;
};

export function auditViewSearch(
  search: Record<string, unknown>,
): AuditViewSearch {
  const { person, ask } = search;
  if (typeof person !== "string") return {};
  return typeof ask === "string" ? { person, ask } : { person };
}

const targetOf = (item: TargetItem): Target => ({
  kind: item.kind,
  id: item.id,
  topic_id: item.kind === "session" ? null : item.topic_id,
  label:
    item.kind === "session"
      ? "auditView.kind.session"
      : item.conversation_kind === "dm"
        ? "auditView.kind.dm"
        : "auditView.kind.channel",
});

/** The log and the audit view, for the only person who has both. */
export function AuditTabs({ view }: { readonly view: boolean }) {
  const { t } = useI18n();
  if (useMe()?.user?.primary_owner !== true) return null;
  return (
    <LinkTabs aria-label={t("auditView.tabs")}>
      <LinkTab asChild current={!view}>
        <Link to="/audit-log" activeOptions={{ exact: true }}>
          {t("auditView.tab.log")}
        </Link>
      </LinkTab>
      <LinkTab asChild current={view}>
        <Link to="/audit-log/view">{t("auditView.name")}</Link>
      </LinkTab>
    </LinkTabs>
  );
}

export function AuditViewScreen() {
  const { t } = useI18n();
  const primary = useMe()?.user?.primary_owner === true;
  return (
    <Page
      title={t("auditView.name")}
      description={primary ? t("auditView.description") : undefined}
    >
      {primary ? <AuditView /> : <NotPrimaryOwner />}
    </Page>
  );
}

function NotPrimaryOwner() {
  const { t } = useI18n();
  const name = useMe()?.workspace_primary_owner?.display_name;
  return (
    <>
      <Text>
        {name
          ? t("auditView.onlyPrimaryNamed", { name })
          : t("auditView.onlyPrimary")}
      </Text>
      <NoPrimaryOwner />
    </>
  );
}

function AuditView() {
  const { person, ask } = auditViewSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  const [asking, setAsking] = useState<Target | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const reads = useRef(0);

  return (
    <div className="flex min-w-0 flex-col gap-[var(--werft-space-block)]">
      <AuditTabs view />
      {opened ? (
        <Reading
          key={opened.read}
          opened={opened}
          onEnd={() => setOpened(null)}
          onOpenSession={(id) =>
            setAsking({
              kind: "session",
              id,
              topic_id: null,
              label: "auditView.kind.session",
            })
          }
        />
      ) : (
        <>
          {person ? (
            <Targets
              key={person}
              person={person}
              ask={ask}
              onRead={(target) => {
                setAsking(target);
                // Asked once: closing the reason leaves the list.
                if (ask)
                  void navigate({
                    to: "/audit-log/view",
                    search: { person },
                    replace: true,
                  });
              }}
            />
          ) : (
            <FindPerson />
          )}
          <SlackSetting />
        </>
      )}
      {asking ? (
        <ReasonDialog
          target={asking}
          onClose={() => setAsking(null)}
          onConfirm={(reason) => {
            reads.current += 1;
            setOpened({ ...asking, reason, read: reads.current });
            setAsking(null);
          }}
        />
      ) : null}
    </div>
  );
}

function FindPerson() {
  const { t } = useI18n();
  const { client } = useWerft();
  const self = useMe()?.user?.id;
  const [q, setQ] = useState("");
  const members = useQuery({
    queryKey: scopedKey(client, "audit-view", "members", q.trim()),
    queryFn: () =>
      unwrap(
        client.GET("/v1/members", {
          params: {
            query: { limit: 20, ...(q.trim() ? { q: q.trim() } : {}) },
          },
        }),
      ) as Promise<ListMembersResponse>,
  });
  // One's own reads need no audit view.
  const found = members.data?.items.filter((member) => member.user_id !== self);
  return (
    <SettingsSection
      title={t("auditView.find")}
      description={t("auditView.findHint")}
    >
      <div className="flex flex-col gap-4">
        {/* SearchInput sizes itself for a row; in a column it would be tall. */}
        <div className="flex">
          <SearchInput
            value={q}
            aria-label={t("auditView.find")}
            onChange={(event) => setQ(event.target.value)}
          />
        </div>
        {members.isPending ? (
          <StatusScreen kind="loading" />
        ) : members.error ? (
          <LoadFailure
            error={members.error}
            onRetry={() => void members.refetch()}
          />
        ) : found?.length ? (
          <RowList variant="joined" aria-label={t("auditView.find")}>
            {found.map((member) => (
              <SettingRow
                key={member.user_id}
                title={member.display_name}
                description={member.email}
                actions={
                  <Button asChild variant="outline" size="sm">
                    <Link
                      to="/audit-log/view"
                      search={{ person: member.user_id }}
                    >
                      {t("auditView.pick")}
                    </Link>
                  </Button>
                }
              />
            ))}
          </RowList>
        ) : (
          <Text>{t("auditView.noMembers")}</Text>
        )}
      </div>
    </SettingsSection>
  );
}

const TARGET_COLUMNS = [
  "auditView.column.kind",
  "auditView.column.agent",
  "auditView.column.last",
  "auditView.column.status",
] as const satisfies readonly MessageKey[];

function Targets({
  person,
  ask,
  onRead,
}: {
  readonly person: string;
  readonly ask: string | undefined;
  readonly onRead: (target: Target) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const members = useQuery(memberSummariesQuery(client, [person]));
  const listed = useInfiniteQuery({
    queryKey: scopedKey(client, "audit-view", "targets", person),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/workspace/audit-targets", {
          params: {
            query: {
              user_id: person,
              limit: 50,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListAuditTargetsResponse>,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
  const items = listed.data?.pages.flatMap((page) => page.items) ?? [];
  const agents = useQuery(agentsQuery(client));
  const asked = ask
    ? items.map(targetOf).find(({ id, topic_id }) => (topic_id ?? id) === ask)
    : undefined;
  const { hasNextPage, isFetching, isError, fetchNextPage } = listed;
  // biome-ignore lint/correctness/useExhaustiveDependencies: onRead and asked are new each render; asking once ends `ask`
  useEffect(() => {
    if (asked) onRead(asked);
    else if (ask && hasNextPage && !isFetching && !isError)
      void fetchNextPage();
  }, [ask, asked?.id, hasNextPage, isFetching, isError]);
  return (
    <SettingsSection
      title={t("auditView.targets")}
      description={t("auditView.targetsHint", {
        name:
          members.data?.items.find(({ user_id }) => user_id === person)
            ?.display_name ?? "—",
      })}
    >
      <div className="flex flex-col gap-4">
        <div>
          <Button asChild variant="ghost" size="sm">
            <Link to="/audit-log/view">{t("auditView.other")}</Link>
          </Button>
        </div>
        {listed.isPending ? (
          <StatusScreen kind="loading" />
        ) : listed.error ? (
          <LoadFailure
            error={listed.error}
            onRetry={() => void listed.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState title={t("auditView.none")} />
        ) : (
          <TableContainer label={t("auditView.targets")} framed>
            <Table aria-label={t("auditView.targets")} stackOnPhone>
              <TableHeader>
                <TableRow>
                  {TARGET_COLUMNS.map((column) => (
                    <TableHead key={column} scope="col">
                      {t(column)}
                    </TableHead>
                  ))}
                  <TableHead scope="col">
                    <span className="sr-only">{t("auditView.read")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const target = targetOf(item);
                  const agent =
                    agents.data?.items.find(({ id }) => id === item.agent_id)
                      ?.name ?? "—";
                  const [kindColumn, agentColumn, lastColumn, statusColumn] =
                    TARGET_COLUMNS;
                  // What hiding it, or finding it hidden, names it by.
                  const name =
                    item.kind === "session" ? item.id : item.topic_id;
                  const short =
                    name && (item.kind === "session" || item.hidden_at)
                      ? shortSessionId(name)
                      : null;
                  const said = `${t(target.label)}${short ? ` ${short}` : ""}, ${agent}`;
                  return (
                    <TableRow
                      key={`${item.kind}:${name ?? item.id}`}
                      className={PHONE_ROW}
                    >
                      <TableCell
                        className={PHONE_LINE}
                        data-label={t(kindColumn)}
                      >
                        <span>
                          {t(target.label)}
                          {short && name ? (
                            <>
                              {" "}
                              <Code title={name}>{short}</Code>
                            </>
                          ) : null}
                        </span>
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        className={PHONE_LINE}
                        data-label={t(agentColumn)}
                      >
                        {agent}
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        className={PHONE_LINE}
                        data-label={t(lastColumn)}
                      >
                        {formatTimestamp(item.last_activity_at, locale)}
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        className={PHONE_LINE}
                        data-label={t(statusColumn)}
                      >
                        {item.hidden_at ? (
                          <Badge>{t("auditView.rowHidden")}</Badge>
                        ) : item.kind !== "session" ? (
                          "—"
                        ) : item.frozen ? (
                          <Badge>{t("auditView.frozen")}</Badge>
                        ) : (
                          t(
                            `sessions.status.${sessionStateName({ admission_state: "active", ...item })}`,
                          )
                        )}
                      </TableCell>
                      <TableCell keepOnPhone className={PHONE_LINE}>
                        <span className="flex justify-end gap-2">
                          {name && !item.hidden_at ? (
                            <Button asChild variant="outline" size="sm">
                              <Link
                                to="/sessions/hidden/new"
                                search={{ conversation: name }}
                                aria-label={t("auditView.deleteOf", {
                                  kind: said,
                                })}
                              >
                                {t("hiddenConversations.delete")}
                              </Link>
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={t("auditView.readOf", { kind: said })}
                            onClick={() => onRead(target)}
                          >
                            {t("auditView.read")}
                          </Button>
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
        {listed.hasNextPage ? (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                if (!listed.isFetchingNextPage) void listed.fetchNextPage();
              }}
            >
              {t("auditView.more")}
            </Button>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

/** As the server judges it: invisible characters alone give no reason. */
const says = (value: string) =>
  /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(value);

function ReasonDialog({
  target,
  onClose,
  onConfirm,
}: {
  readonly target: Target;
  readonly onClose: () => void;
  readonly onConfirm: (reason: Reason) => void;
}) {
  const { t } = useI18n();
  const [category, setCategory] = useState<Category | "">("");
  const [text, setText] = useState("");
  const [reference, setReference] = useState("");
  const complete = category !== "" && says(text) && says(reference);
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("auditView.reason.title")}
      target={t(target.label)}
      consequence={t("auditView.reason.lead")}
      confirmLabel={t("auditView.read")}
      cancelLabel={t("common.cancel")}
      confirmReason={complete ? undefined : t("common.fillFirst")}
      onConfirm={() => {
        if (!complete) return;
        onConfirm({
          justification_category: category,
          justification: text.trim(),
          justification_reference: reference.trim(),
        });
      }}
    >
      <div className="flex flex-col gap-4">
        <Field>
          <FieldLabel>{t("auditView.reason.kind")}</FieldLabel>
          <NativeSelect
            required
            value={category}
            onChange={(event) =>
              setCategory(event.target.value as Category | "")
            }
          >
            <option value="">{t("auditView.reason.kindPick")}</option>
            {Object.entries(CATEGORY).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel>{t("auditView.reason.text")}</FieldLabel>
          <Textarea
            required
            maxLength={1000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <FieldDescription>{t("auditView.reason.textHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>{t("auditView.reason.reference")}</FieldLabel>
          <Input
            required
            maxLength={200}
            value={reference}
            onChange={(event) => setReference(event.target.value)}
          />
          <FieldDescription>
            {t("auditView.reason.referenceHint")}
          </FieldDescription>
        </Field>
      </div>
    </ConfirmDialog>
  );
}

/**
 * One open read. Every request is its own audit record, so nothing refetches
 * or retries by itself, and nothing stays cached once it closes.
 */
function Reading({
  opened,
  onEnd,
  onOpenSession,
}: {
  readonly opened: Opened;
  readonly onEnd: () => void;
  readonly onOpenSession: (id: string) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const read = useInfiniteQuery({
    queryKey: scopedKey(
      client,
      "audit-view",
      "read",
      opened.id,
      String(opened.read),
    ),
    queryFn: async ({
      pageParam,
    }): Promise<AuditReadResponse | ConversationAuditReadResponse> => {
      const body = {
        ...opened.reason,
        limit: 50,
        ...(pageParam ? { cursor: pageParam } : {}),
      };
      return opened.kind === "session"
        ? ((await unwrap(
            client.POST("/v1/sessions/{id}/audit-read", {
              params: { path: { id: opened.id } },
              body,
            }),
          )) as AuditReadResponse)
        : ((await unwrap(
            client.POST("/v1/conversations/{conversation_id}/audit-read", {
              params: { path: { conversation_id: opened.id } },
              body: { ...body, topic_id: opened.topic_id },
            }),
          )) as ConversationAuditReadResponse);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) =>
      ("turns" in page ? page.turns.next_cursor : page.next_cursor) ??
      undefined,
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const pages = read.data?.pages ?? [];
  return (
    <section
      aria-label={t("auditView.reading")}
      className="flex min-w-0 flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-card p-4">
        <div className="flex min-w-0 flex-col gap-1">
          <strong className="[overflow-wrap:anywhere]">
            {`${t("auditView.reading")}: ${t(opened.label)} · ${opened.reason.justification_reference} · ${opened.reason.justification}`}
          </strong>
          <Text variant="meta">{t("auditView.readingHint")}</Text>
        </div>
        <Button type="button" variant="outline" onClick={onEnd}>
          {t("auditView.end")}
        </Button>
      </div>
      {pages.map((page, index) =>
        "turns" in page ? (
          <SessionPage
            // biome-ignore lint/suspicious/noArrayIndexKey: pages only append
            key={index}
            page={page}
            first={index === 0}
            opened={opened}
          />
        ) : (
          <ConversationPage
            // biome-ignore lint/suspicious/noArrayIndexKey: pages only append
            key={index}
            page={page}
            onOpenSession={onOpenSession}
          />
        ),
      )}
      {read.isPending ? <StatusScreen kind="loading" /> : null}
      {read.error ? (
        <LoadFailure
          error={read.error}
          onRetry={() =>
            void (pages.length ? read.fetchNextPage() : read.refetch())
          }
        />
      ) : null}
      {read.hasNextPage && !read.error ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              if (!read.isFetchingNextPage) void read.fetchNextPage();
            }}
          >
            {t("auditView.more")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function SlackLink({ url }: { readonly url: string }) {
  const { t } = useI18n();
  return (
    <TextLink href={url} target="_blank" newTabLabel={t("auditView.newTab")}>
      {t("auditView.openSlack")}
    </TextLink>
  );
}

type AuthorKind = AuditReadResponse["turns"]["items"][number]["author_kind"];

const AUTHOR = {
  guest: "auditView.author.guest",
  external: "auditView.author.external",
  unconfirmed: "auditView.author.unconfirmed",
} as const satisfies Record<
  Exclude<NonNullable<AuthorKind>, "member">,
  MessageKey
>;

function Block({
  label,
  author,
  children,
}: {
  readonly label: string;
  /** Who wrote it in Slack. A member of the company gets no badge. */
  readonly author?: AuthorKind;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Text variant="meta">{label}</Text>
        {author && author !== "member" ? (
          <Badge>{t(AUTHOR[author])}</Badge>
        ) : null}
      </div>
      <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {children}
      </div>
    </div>
  );
}

const CARD =
  "flex min-w-0 flex-col gap-3 rounded-card border border-border bg-card p-4";

const RESULT_WITHHELD = {
  personal_connection: "auditView.toolPersonal",
  connection_not_recorded: "auditView.toolUnrecorded",
  may_hold_personal: "auditView.toolMayHold",
} as const satisfies Record<
  NonNullable<
    AuditToolCallsResponse["calls"][number]["result_withheld"]
  >["reason"],
  MessageKey
>;

/**
 * One turn's tool inputs and results, read the first time it is unfolded.
 * That request is its own audit record; folding and unfolding again is not.
 */
function ToolBodies({
  opened,
  turnId,
}: {
  readonly opened: Opened;
  readonly turnId: string;
}) {
  const { locale, t } = useI18n();
  const { client } = useWerft();
  const [asked, setAsked] = useState(false);
  const read = useQuery({
    queryKey: scopedKey(
      client,
      "audit-view",
      "tools",
      opened.id,
      String(opened.read),
      turnId,
    ),
    queryFn: async () =>
      (await unwrap(
        client.POST("/v1/sessions/{id}/turns/{turn_id}/audit-tool-calls", {
          params: { path: { id: opened.id, turn_id: turnId } },
          body: opened.reason,
        }),
      )) as AuditToolCallsResponse,
    enabled: asked,
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open) setAsked(true);
      }}
    >
      <summary className="w-fit cursor-pointer rounded-control py-0.5 max-md:py-2.5">
        {t("auditView.toolOpen")}
      </summary>
      <div className="mt-2 flex min-w-0 flex-col gap-3">
        <Text variant="meta">{t("auditView.toolRecorded")}</Text>
        {asked && read.isPending ? <StatusScreen kind="loading" /> : null}
        {read.error === null ? null : read.error instanceof ApiError &&
          reasonCode(read.error) === "archived_events_lost" ? (
          <EmptyState size="sm" title={t("auditView.toolLost")} />
        ) : (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        )}
        {read.data?.withheld ? (
          <Text variant="meta">{t("auditView.toolWithheld")}</Text>
        ) : null}
        {read.data?.calls.map((call) => (
          <div key={call.tool_call_id} className="flex min-w-0 flex-col gap-1">
            <span className="font-mono text-caption">{call.name}</span>
            {call.input === undefined ? null : (
              <>
                <Text variant="meta">{t("auditView.toolInput")}</Text>
                <CodeBlock className="max-h-60 overflow-y-auto">
                  {JSON.stringify(call.input, null, 2)}
                </CodeBlock>
              </>
            )}
            {call.result ? (
              <>
                <Text variant="meta">
                  {t(
                    call.result.not_run
                      ? "auditView.toolNotRun"
                      : call.result.is_error
                        ? "auditView.toolFailed"
                        : "auditView.toolResult",
                  )}
                </Text>
                <CodeBlock className="max-h-60 overflow-y-auto">
                  {call.result.text}
                </CodeBlock>
              </>
            ) : null}
            {call.result_withheld ? (
              <>
                <Text variant="meta">
                  {t(
                    call.result_withheld.is_error
                      ? "auditView.toolFailed"
                      : "auditView.toolResult",
                  )}
                  {" · "}
                  {formatTimestamp(call.result_withheld.at, locale)}
                </Text>
                <Text>{t(RESULT_WITHHELD[call.result_withheld.reason])}</Text>
              </>
            ) : null}
          </div>
        ))}
        {read.data?.truncated ? (
          <Text variant="meta">{t("auditView.toolTruncated")}</Text>
        ) : null}
      </div>
    </details>
  );
}

function SessionPage({
  page,
  first,
  opened,
}: {
  readonly page: AuditReadResponse;
  readonly first: boolean;
  readonly opened: Opened;
}) {
  const { t, locale } = useI18n();
  const title = page.title_hidden
    ? t("auditView.hidden")
    : (page.session.title ?? t("auditView.untitled"));
  return (
    <>
      {first ? <Block label={t("auditView.title")}>{title}</Block> : null}
      {first && page.turns.items.length === 0 ? (
        <Text>{t("auditView.empty")}</Text>
      ) : null}
      {first && page.turns.items.length > 0 ? (
        <Text variant="meta">{t("auditView.answerNote")}</Text>
      ) : null}
      {page.turns.items.map(({ tools = [], ...turn }) => (
        // An api before this field sends no `tools`.
        <article key={turn.turn_id} className={CARD}>
          <Text variant="meta">{formatTimestamp(turn.created_at, locale)}</Text>
          <Block label={t("auditView.instruction")} author={turn.author_kind}>
            {turn.message_hidden ? t("auditView.hidden") : turn.message}
          </Block>
          {turn.source_deleted_at && !turn.message_hidden ? (
            <Text variant="meta">{t("auditView.deletedNote")}</Text>
          ) : null}
          {turn.slack_permalink ? (
            <SlackLink url={turn.slack_permalink} />
          ) : null}
          {tools.length > 0 ? (
            <>
              <Block label={t("auditView.tools")}>
                {tools
                  .map(({ name, count }) =>
                    t("auditView.toolCount", { name, count: String(count) }),
                  )
                  .join(", ")}
              </Block>
              <ToolBodies opened={opened} turnId={turn.turn_id} />
            </>
          ) : null}
          {turn.answer ? (
            <Block label={t("auditView.answer")}>{turn.answer}</Block>
          ) : turn.answer_archived === undefined ? null : (
            // An api before the field cannot tell a moved answer from none.
            <Block label={t("auditView.answer")}>
              {t(
                turn.answer_archived
                  ? "auditView.answerArchived"
                  : "auditView.noAnswer",
              )}
            </Block>
          )}
        </article>
      ))}
    </>
  );
}

type AuditedTurn = ConversationAuditReadResponse["items"][number];
type BodyState = NonNullable<AuditedTurn["messages"][number]["body_state"]>;

const BODY_STATE = {
  withheld: "agent.conversations.withheld",
  loading: "agent.conversations.detail.body.loading",
  not_loaded: "agent.conversations.detail.body.not_loaded",
  unavailable: "agent.conversations.detail.body.unavailable",
  deleted: "agent.conversations.detail.body.deleted",
  hidden: "auditView.hidden",
  no_access: "auditView.noAccess",
} as const satisfies Record<BodyState, MessageKey>;

/** The words, or why there are none. A web text gone is Werft's own copy. */
function Body({
  body,
  state,
  web = false,
}: {
  readonly body: string | null;
  readonly state: BodyState | null;
  readonly web?: boolean;
}) {
  const { t } = useI18n();
  if (body !== null) return body;
  if (state === null) return null;
  return (
    <em>
      {t(
        web && state === "unavailable"
          ? "auditView.cleaned"
          : BODY_STATE[state],
      )}
    </em>
  );
}

function ConversationPage({
  page,
  onOpenSession,
}: {
  readonly page: ConversationAuditReadResponse;
  readonly onOpenSession: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  if (page.items.length === 0) return <Text>{t("auditView.empty")}</Text>;
  return page.items.map((item) => (
    <article key={item.turn.id} className={CARD}>
      <Text variant="meta">
        {formatTimestamp(item.turn.started_at, locale)}
      </Text>
      {item.messages.map((message) => (
        <Block
          key={message.id}
          label={t("auditView.instruction")}
          author={message.author_kind}
        >
          <Body
            body={message.body}
            state={message.body_state}
            web={message.source === "web"}
          />
          {message.slack ? (
            <div>
              <SlackLink url={message.slack.url} />
            </div>
          ) : null}
        </Block>
      ))}
      {item.slack_only ? (
        <Block
          label={t("auditView.instruction")}
          author={item.slack_only.author_kind}
        >
          <Body
            body={item.slack_only.body}
            state={item.slack_only.body_state}
          />
          {item.slack_only.slack ? (
            <div>
              <SlackLink url={item.slack_only.slack.url} />
            </div>
          ) : null}
        </Block>
      ) : null}
      {item.answer ? (
        <Block label={t("auditView.answer")}>
          <Body body={item.answer.body} state={item.answer.body_state} />
        </Block>
      ) : null}
      {item.session_ids.length > 0 ? (
        <Block label={t("auditView.opened")}>
          <div className="flex flex-wrap gap-2">
            {item.session_ids.map((id, index) => (
              <Button
                key={id}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenSession(id)}
              >
                {`${t("auditView.readOf", { kind: t("auditView.kind.session") })} ${index + 1}`}
              </Button>
            ))}
          </div>
        </Block>
      ) : null}
    </article>
  ));
}

/** Whether audit reads show what people wrote in Slack. */
function SlackSetting() {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const workspace = useMe()?.workspace;
  const shown = !(workspace?.settings.audit_slack_text_hidden ?? false);
  const [asking, setAsking] = useState(false);
  const save = useMutation<unknown, ApiError, boolean>({
    mutationFn: (show) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/audit-slack-text", {
          params: { path: { id: workspace?.id ?? "" } },
          body: { audit_slack_text_hidden: !show },
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me }),
    onSettled: () => setAsking(false),
  });
  return (
    <SettingsSection
      {...sectionTarget("audit-view")}
      title={t("auditView.settings")}
      rows={
        <>
          <LandOnHash />
          <SettingRow
            id="audit_slack_text_hidden"
            title={t("setting.audit_slack_text_hidden.name")}
            description={t("auditView.slackHint")}
            control={
              <Switch
                checked={shown}
                aria-disabled={save.isPending || undefined}
                disabled={workspace === undefined}
                onCheckedChange={() => setAsking(true)}
              />
            }
            result={
              save.error ? (
                <RefusalNote>{t(errorKey(save.error.code))}</RefusalNote>
              ) : undefined
            }
          />
          <ConfirmDialog
            open={asking}
            onOpenChange={setAsking}
            busy={save.isPending}
            title={t(
              shown ? "auditView.slackOffTitle" : "auditView.slackOnTitle",
            )}
            consequence={t(
              shown ? "auditView.slackOffBody" : "auditView.slackOnBody",
            )}
            confirmLabel={t(shown ? "auditView.slackOff" : "auditView.slackOn")}
            cancelLabel={t("common.cancel")}
            onConfirm={() => save.mutate(!shown)}
          />
        </>
      }
    />
  );
}
