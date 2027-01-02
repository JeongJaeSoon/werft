import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  EgressRequestLine,
  EgressRequestUnseen,
  ListEgressRequestsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Code,
  EmptyState,
  Link as FileLink,
  FilterBar,
  formatTableDateTime,
  Link,
  NativeSelect,
  NativeSelectOption,
  PageHeadPart,
  SettingsSection,
  Skeleton,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
} from "@werft-ai/ui";
import { Download } from "lucide-react";
import { useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { AddressCode } from "../components/address-code.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { PagedListFooter } from "../components/paged-list-footer.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { AddressesToMembers } from "./access-log.tsx";
import { type Secret, secretAddress, secretName } from "./secrets-data.ts";
import { dayText } from "./secrets-table.tsx";

type Level = EgressRequestLine["key_level"];
type Picks = {
  readonly connection_id?: string;
  readonly key_level?: Level;
  readonly requester_id?: string;
};

const LEVEL = {
  workspace: "secrets.requests.level.workspace",
  agent: "secrets.requests.level.agent",
  none: "secrets.requests.level.none",
} as const satisfies Record<Level, MessageKey>;

const ENDED = {
  echo_cut: "secrets.requests.result.echo_cut",
  upstream_failed: "secrets.requests.result.upstream_failed",
  client_closed: "secrets.requests.result.client_closed",
} as const satisfies Partial<
  Record<NonNullable<EgressRequestLine["end_reason"]>, MessageKey>
>;

/** Nothing after a path's `?`, not even the names. */
const requestText = ({ method, path, ...address }: EgressRequestLine) =>
  `${method} ${secretAddress(address)}${path.split("?", 1)[0]}`;

/** Whose secret it names: one deleted since has no name left. */
const secretOf = (
  t: Translate,
  line: Pick<EgressRequestLine, "connection_id" | "connection_name"> & {
    readonly identity?: EgressRequestLine["identity"];
  },
) =>
  line.connection_name ??
  (line.identity === "github_app"
    ? "GitHub App"
    : line.connection_id === null
      ? t("secrets.requests.level.none")
      : t("secrets.requests.secret.deleted"));

function Result({ line }: { readonly line: EgressRequestLine }) {
  const { t } = useI18n();
  const { end_reason: end, status } = line;
  if (end === null)
    return (
      <StatusText status="idle">
        {t("secrets.requests.result.unknown")}
      </StatusText>
    );
  const cut = end === "done" ? null : t(ENDED[end]);
  const failed =
    end === "echo_cut" || end === "upstream_failed" || (status ?? 0) >= 400;
  return (
    <StatusText status={failed ? "failed" : cut === null ? "done" : "idle"}>
      {[status, cut].filter((part) => part !== null).join(" · ")}
    </StatusText>
  );
}

function Pick({
  label,
  all,
  value,
  choices,
  onPick,
}: {
  readonly label: string;
  readonly all: string;
  readonly value: string | undefined;
  readonly choices: readonly (readonly [value: string, label: string])[];
  readonly onPick: (value: string | undefined) => void;
}) {
  return (
    <NativeSelect
      aria-label={label}
      value={value ?? ""}
      onChange={(event) => onPick(event.target.value || undefined)}
    >
      <NativeSelectOption value="">{all}</NativeSelectOption>
      {choices.map(([choice, name]) => (
        <NativeSelectOption key={choice} value={choice}>
          {name}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/**
 * The requests that went to the secrets' addresses: a line for each of a
 * session the reader may view, and the rest only as totals.
 */
export function SecretRequests({
  agentId,
  secrets,
}: {
  /** Null for every agent of the workspace. */
  readonly agentId: string | null;
  readonly secrets: readonly Secret[];
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [picks, setPicks] = useState<Picks>({});
  const pick = (name: keyof Picks, value: string | undefined) => {
    const { [name]: _, ...rest } = picks;
    setPicks(value === undefined ? rest : { ...rest, [name]: value });
  };
  const lines = useInfiniteQuery({
    queryKey: scopedKey(
      client,
      "secret-requests",
      agentId ?? "workspace",
      JSON.stringify(picks),
    ),
    queryFn: ({ pageParam }) => {
      const query = { ...picks, ...(pageParam ? { cursor: pageParam } : {}) };
      return (
        agentId === null
          ? unwrap(
              client.GET("/v1/workspace/egress-requests", {
                params: { query },
              }),
            )
          : unwrap(
              client.GET("/v1/agents/{id}/egress-requests", {
                params: { path: { id: agentId }, query },
              }),
            )
      ) as Promise<ListEgressRequestsResponse>;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    placeholderData: keepPreviousData,
  });
  const title = t("secrets.requests.title");
  if (isApiError(lines.error, "FORBIDDEN")) {
    return (
      <SettingsSection title={title}>
        <AddressesToMembers />
      </SettingsSection>
    );
  }
  const items = lines.data?.pages.flatMap((page) => page.items) ?? [];
  const first = lines.data?.pages[0];
  // The agents' own are not in the workspace's list: those the page names too.
  const known = new Map<string, string>();
  for (const line of [...items, ...(first?.unseen ?? [])]) {
    if (line.connection_id !== null)
      known.set(line.connection_id, secretOf(t, line));
  }
  for (const secret of secrets) known.set(secret.id, secretName(secret));
  if (picks.connection_id && !known.has(picks.connection_id))
    known.set(picks.connection_id, t("secrets.requests.secret.deleted"));
  const params = new URLSearchParams({ language: locale, ...picks });
  const file = `/v1/${agentId === null ? "workspace" : `agents/${agentId}`}/egress-requests/file?${params}`;
  // Naming the person would tell whose the unseen ones are.
  const unseen = picks.requester_id ? [] : (first?.unseen ?? []);
  return (
    <>
      <SettingsSection
        title={title}
        description={t(
          agentId === null
            ? "secrets.requests.workspace.description"
            : "secrets.requests.agent.description",
        )}
        actions={
          items.length === 0 ? null : (
            // In the description's line it would push the tabs down.
            <PageHeadPart at="actions">
              <Button asChild variant="outline" size="sm">
                <FileLink href={file} download className="hover:no-underline">
                  <Download aria-hidden="true" />
                  {t("secrets.requests.csv")}
                </FileLink>
              </Button>
            </PageHeadPart>
          )
        }
      >
        <FilterBar>
          <Pick
            label={t("secrets.requests.secret.label")}
            all={t("secrets.requests.secret.all")}
            value={picks.connection_id}
            choices={[...known]}
            onPick={(value) => pick("connection_id", value)}
          />
          <Pick
            label={t("secrets.requests.level.label")}
            all={t("secrets.requests.level.all")}
            value={picks.key_level}
            choices={Object.entries(LEVEL).map(([level, key]) => [
              level,
              t(key),
            ])}
            onPick={(value) => pick("key_level", value)}
          />
          <Pick
            label={t("secrets.requests.requester.label")}
            all={t("secrets.requests.requester.all")}
            value={picks.requester_id}
            choices={(first?.requesters ?? []).map(
              ({ requester_id, requester_name }) => [
                requester_id,
                requester_name,
              ],
            )}
            onPick={(value) => pick("requester_id", value)}
          />
        </FilterBar>
        {lines.isPending ? (
          <Skeleton width="60%" label={t("status.loading.title")} />
        ) : lines.isError && lines.data === undefined ? (
          <LoadFailure
            error={lines.error}
            onRetry={() => void lines.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            framed
            size="sm"
            title={t(
              Object.keys(picks).length > 0
                ? "secrets.requests.noMatch"
                : "secrets.requests.empty",
            )}
          />
        ) : (
          <Lines lines={items} title={title} agents={agentId === null} />
        )}
        {lines.data === undefined ? null : (
          <PagedListFooter list={lines} stale={lines.isPlaceholderData} />
        )}
      </SettingsSection>
      {unseen.length === 0 ? null : <Unseen totals={unseen} />}
    </>
  );
}

function Lines({
  lines,
  title,
  agents,
}: {
  readonly lines: readonly EgressRequestLine[];
  readonly title: string;
  /** Whether the lines are of several agents. */
  readonly agents: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <TableContainer label={title}>
      <Table aria-label={title} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1.3}>
              {t("secrets.requests.column.at")}
            </TableHead>
            {agents ? (
              <TableHead scope="col" ratio={1.2}>
                {t("secrets.requests.column.agent")}
              </TableHead>
            ) : null}
            <TableHead scope="col" ratio={1.8}>
              {t("secrets.requests.column.secret")}
            </TableHead>
            <TableHead scope="col" ratio={3}>
              {t("secrets.requests.column.request")}
            </TableHead>
            <TableHead scope="col" ratio={1.3}>
              {t("secrets.requests.column.result")}
            </TableHead>
            <TableHead scope="col" ratio={1.2}>
              {t("secrets.requests.column.requester")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("secrets.requests.column.session")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((line) => {
            const agent =
              line.agent_name ?? t("secrets.requests.agent.deleted");
            const secret = secretOf(t, line);
            // Without a value the secret's own cell already says so.
            const level =
              line.connection_id === null ? null : t(LEVEL[line.key_level]);
            const request = requestText(line);
            const recheck = line.recheck_of
              ? t("secrets.requests.recheck")
              : null;
            const requester = line.requester_name ?? t("secrets.unknownPerson");
            return (
              <TableRow key={line.id}>
                <TableCell
                  className="py-2 whitespace-normal"
                  summary={
                    <span className="wrap-anywhere whitespace-normal">
                      {[
                        agents && agent,
                        secret,
                        level,
                        request,
                        recheck,
                        requester,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  }
                >
                  <TableTime value={line.allowed_at} locale={locale} />
                </TableCell>
                {agents ? <TableCell>{agent}</TableCell> : null}
                <TableCell className="py-2 whitespace-normal">
                  <span className="wrap-anywhere">{secret}</span>
                  {level === null ? null : (
                    <span className="block text-caption text-muted-foreground">
                      {level}
                    </span>
                  )}
                </TableCell>
                <TableCell className="py-2 whitespace-normal">
                  <Code className="wrap-anywhere">{request}</Code>
                  {recheck === null ? null : (
                    <span className="block text-caption text-muted-foreground">
                      {recheck}
                    </span>
                  )}
                </TableCell>
                <TableCell className="py-2 whitespace-normal" keepOnPhone>
                  <Result line={line} />
                </TableCell>
                <TableCell>{requester}</TableCell>
                <TableCell keepOnPhone>
                  <Link asChild>
                    <RouterLink
                      to="/sessions/$id"
                      params={{ id: line.session_id }}
                      aria-label={t("secrets.requests.session.for", {
                        time: formatTableDateTime(line.allowed_at, locale),
                      })}
                    >
                      {t("secrets.requests.session.open")}
                    </RouterLink>
                  </Link>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function Unseen({
  totals,
}: {
  readonly totals: readonly EgressRequestUnseen[];
}) {
  const { t, locale } = useI18n();
  const title = t("secrets.unseen.title");
  return (
    <SettingsSection
      title={title}
      titleAs="h3"
      description={t("secrets.unseen.description")}
    >
      <TableContainer label={title} framed>
        <Table aria-label={title} stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={2}>
                {t("secrets.requests.column.secret")}
              </TableHead>
              <TableHead scope="col" ratio={3}>
                {t("secrets.column.address")}
              </TableHead>
              <TableHead scope="col" ratio={1.2}>
                {t("secrets.column.last")}
              </TableHead>
              <TableHead scope="col" ratio={1} variant="numeric">
                {t("secrets.unseen.column.failed")}
              </TableHead>
              <TableHead scope="col" ratio={1} variant="numeric">
                {t("secrets.unseen.column.unknown")}
              </TableHead>
              <TableHead scope="col" ratio={1} variant="numeric">
                {t("secrets.unseen.column.requests")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {totals.map((total) => {
              const address = secretAddress(total);
              const last = dayText(total.last_used_on, locale);
              return (
                <TableRow
                  key={`${total.connection_id}:${total.host}:${total.port}`}
                >
                  <TableCell
                    className="py-2 wrap-anywhere whitespace-normal"
                    summary={
                      <span className="wrap-anywhere whitespace-normal">
                        {[
                          address,
                          last,
                          `${t("secrets.unseen.column.failed")} ${total.failed}`,
                          `${t("secrets.unseen.column.unknown")} ${total.unknown_end}`,
                        ].join(" · ")}
                      </span>
                    }
                  >
                    {secretOf(t, total)}
                  </TableCell>
                  <TableCell className="py-2 whitespace-normal">
                    <AddressCode address={address} />
                  </TableCell>
                  <TableCell>{last}</TableCell>
                  <TableCell variant="numeric">{total.failed}</TableCell>
                  <TableCell variant="numeric">{total.unknown_end}</TableCell>
                  <TableCell variant="numeric" keepOnPhone>
                    {total.requests}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </SettingsSection>
  );
}
