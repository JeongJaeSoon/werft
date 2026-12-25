import { useQuery } from "@tanstack/react-query";
import { isApiError } from "@werft-ai/client";
import type {
  ListPushRequestsResponse,
  PushIntent,
  PushRequest,
  SessionDetail,
} from "@werft-ai/contracts";
import { sessionGithubWorkQuery } from "@werft-ai/core";
import { githubFailureKey, useWerft } from "@werft-ai/react";
import { sessionRepositoriesOf } from "@werft-ai/react/components";
import { Button, Code, Link, RelativeTime, Text } from "@werft-ai/ui";
import { GitPullRequest, Upload } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { LoadFailure } from "../components/load-failure.tsx";
import { withNodes } from "../components/with-nodes.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { OutputRow, OutputRows } from "./session-output-row.tsx";

// The link comes from the forge's answer: only an https address is shown as
// one.
const isHttpsUrl = (url: string | null): url is string =>
  typeof url === "string" && url.startsWith("https://");

/**
 * Why the request ended without what it asked for, as a key: the push's
 * reason, or the pull request's when the push went. A pull request still
 * tried again has not ended.
 */
function endedWithout(request: PushRequest): MessageKey | null {
  if (request.state === "failed" || request.push_error !== null) {
    return githubFailureKey(request.push_error);
  }
  return request.pr_error === null ||
    request.pr_state === "due" ||
    request.pr_state === "opening"
    ? null
    : githubFailureKey(request.pr_error);
}

type Row =
  | { kind: "request"; at: string; request: PushRequest }
  | { kind: "intent"; at: string; intent: PushIntent };

/**
 * Rows of the list: every push request, plus the intents that have no
 * request (still waiting, or ended without one). A `requested` intent is its
 * request's row already.
 */
function rowsOf(data: ListPushRequestsResponse): Row[] {
  const rows: Row[] = [
    ...data.items.map(
      (request): Row => ({
        kind: "request",
        at: request.requested_at,
        request,
      }),
    ),
    ...(data.intents ?? [])
      .filter((intent) => intent.status !== "requested")
      .map(
        (intent): Row => ({ kind: "intent", at: intent.created_at, intent }),
      ),
  ];
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * A session branch is `agent/<session uuid>`; the full uuid says nothing the
 * first block does not, so the name is cut there and the whole one is the
 * hover title.
 */
function shortBranch(branch: string): string {
  return branch.replace(/^(agent\/[0-9a-f]{8})[0-9a-f-]{20,}$/i, "$1…");
}

type Names = ReadonlyMap<string, string | null>;

const targetText = (repositoryId: string, names: Names, branch: string) =>
  `${names.get(repositoryId) ?? repositoryId} ← ${shortBranch(branch)}`;

function Target({
  repositoryId,
  names,
  branch,
}: {
  readonly repositoryId: string;
  readonly names: Names;
  readonly branch: string;
}) {
  return <span title={branch}>{targetText(repositoryId, names, branch)}</span>;
}

const MOMENT_KEY = {
  requested: "session.github.at.requested",
  approved: "session.github.at.approved",
  rejected: "session.github.at.rejected",
  pushed: "session.github.at.pushed",
  failed: "session.github.at.failed",
} as const satisfies Record<string, MessageKey>;

type Moment = keyof typeof MOMENT_KEY;

/**
 * The time a row shows and what it is the time of: the latest step the API
 * dates. The pull request has no time of its own, so an opened one shows its
 * push. A step whose time is missing falls back to the request.
 */
function momentOf(request: PushRequest): { moment: Moment; at: string } {
  const step: [Moment, string | null] =
    request.state === "approved" || request.state === "pushing"
      ? ["approved", request.resolved_at]
      : request.state === "rejected"
        ? ["rejected", request.resolved_at]
        : request.state === "pushed"
          ? ["pushed", request.finished_at]
          : request.state === "failed"
            ? ["failed", request.finished_at]
            : ["requested", request.requested_at];
  return step[1] === null
    ? { moment: "requested", at: request.requested_at }
    : { moment: step[0], at: step[1] };
}

/** "요청 3분 전": the relative time after what it is the time of, exact on hover. */
function MomentTime({
  moment,
  at,
}: {
  readonly moment: Moment;
  readonly at: string;
}) {
  const { t, locale } = useI18n();
  return withNodes((vars) => t(MOMENT_KEY[moment], vars), {
    at: <RelativeTime value={at} locale={locale} />,
  });
}

const rowOf = (row: Row) => (row.kind === "request" ? row.request : row.intent);

/**
 * Rows by repository and branch, newest group first, each newest first. The
 * key names the branch, not its rows: a poll that adds a push must not
 * remount the group and fold what the reader opened.
 */
function groupsOf(rows: Row[]): [key: string, rows: Row[]][] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const { repository_id, target_branch } = rowOf(row);
    const key = `${repository_id}\n${target_branch}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups];
}

function BranchGroup({
  rows,
  names,
}: {
  readonly rows: Row[];
  readonly names: Names;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [latest, ...earlier] = rows;
  const render = (row: Row) =>
    row.kind === "request" ? (
      <RequestRow key={row.request.id} request={row.request} names={names} />
    ) : (
      <IntentRow key={row.intent.id} intent={row.intent} names={names} />
    );
  return (
    <>
      {latest === undefined ? null : render(latest)}
      {earlier.length === 0 ? null : (
        <li className="border-b py-1 pl-11">
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0 text-caption"
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
          >
            {open
              ? t("session.github.hideEarlier")
              : t("session.github.showEarlier", { count: earlier.length })}
          </Button>
        </li>
      )}
      {open ? earlier.map(render) : null}
    </>
  );
}

/** Words of one row's meta line, joined by dots. */
function Dotted({ parts }: { readonly parts: readonly ReactNode[] }) {
  return parts.map((part, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed per row.
    <Fragment key={at}>
      {at > 0 ? <span aria-hidden="true"> · </span> : null}
      <span>{part}</span>
    </Fragment>
  ));
}

function Note({
  children,
  alert = false,
}: {
  readonly children: ReactNode;
  readonly alert?: boolean;
}) {
  return (
    <Text
      as="span"
      variant="meta"
      data-slot="output-row-note"
      role={alert ? "alert" : undefined}
    >
      {children}
    </Text>
  );
}

function RequestRow({
  request,
  names,
}: {
  readonly request: PushRequest;
  readonly names: Names;
}) {
  const { t } = useI18n();
  const why = endedWithout(request);
  const opened = request.pr_number !== null && isHttpsUrl(request.pr_url);
  return (
    <OutputRow
      data-push-state={request.state}
      icon={request.pr_state ? GitPullRequest : Upload}
      iconTone={request.state === "failed" ? FAILED_TONE : undefined}
      title={
        <Target
          repositoryId={request.repository_id}
          names={names}
          branch={request.target_branch}
        />
      }
      meta={
        <Dotted
          parts={[
            t(`session.github.state.${request.state}`),
            ...(request.pr_state
              ? [t(`session.github.prState.${request.pr_state}`)]
              : []),
            ...(opened
              ? [
                  <Link
                    key="pr"
                    href={request.pr_url ?? ""}
                    target="_blank"
                    rel="noreferrer"
                    variant="table"
                  >
                    {t("session.github.prNumber", {
                      number: request.pr_number ?? 0,
                    })}
                  </Link>,
                ]
              : []),
            <Code key="commit" title={request.git_commit}>
              {request.git_commit.slice(0, 7)}
            </Code>,
            <MomentTime key="at" {...momentOf(request)} />,
          ]}
        />
      }
      note={
        why === null ? null : (
          <Note alert={request.state === "failed"}>{t(why)}</Note>
        )
      }
    />
  );
}

function IntentRow({
  intent,
  names,
}: {
  readonly intent: PushIntent;
  readonly names: Names;
}) {
  const { t } = useI18n();
  return (
    <OutputRow
      icon={Upload}
      iconTone={intent.status === "failed" ? FAILED_TONE : undefined}
      title={
        <Target
          repositoryId={intent.repository_id}
          names={names}
          branch={intent.target_branch}
        />
      }
      meta={
        <Dotted
          parts={[
            t(`session.github.intent.${intent.status}`),
            <MomentTime key="at" moment="requested" at={intent.created_at} />,
          ]}
        />
      }
      note={
        intent.refusal_code === null ? null : (
          <Note>{t(githubFailureKey(intent.refusal_code))}</Note>
        )
      }
    />
  );
}

const FAILED_TONE = "text-[var(--werft-tone-danger-fg)]";

/**
 * The rows the outputs tab lists for the session's GitHub work: one per
 * branch, its newest push request or intent, with the earlier ones behind a
 * toggle. A request whose pull request is already a row of its own is left
 * out, so a pull request is one row.
 */
function workRows(
  data: ListPushRequestsResponse | undefined,
  listedPullRequests: ReadonlySet<string>,
): [key: string, rows: Row[]][] {
  if (data === undefined) return [];
  return groupsOf(
    rowsOf(data).filter(
      (row) =>
        row.kind !== "request" ||
        row.request.pr_url === null ||
        !listedPullRequests.has(row.request.pr_url),
    ),
  );
}

export function useSessionGitHubWork(session: SessionDetail) {
  const { client } = useWerft();
  // A session may hold only attached repositories, with none of its own.
  return useQuery(
    sessionGithubWorkQuery(client, session.id, {
      enabled: sessionRepositoriesOf(session).length > 0,
    }),
  );
}

/** How many rows the GitHub work adds to the outputs tab; undefined until read. */
export function gitHubWorkCount(
  work: ReturnType<typeof useSessionGitHubWork>,
  listedPullRequests: ReadonlySet<string>,
): number | undefined {
  if (work.data) return workRows(work.data, listedPullRequests).length;
  return work.isPending && work.fetchStatus === "idle" ? 0 : undefined;
}

/**
 * The session's GitHub work as rows of the outputs tab: its push requests
 * with their pull request stage, and the pushes a turn asked for that have
 * no request yet or ended without one, each with why.
 */
export function SessionGitHubWork({
  session,
  work,
  listedPullRequests,
}: {
  readonly session: SessionDetail;
  readonly work: ReturnType<typeof useSessionGitHubWork>;
  /** Pull requests already rows of the tab, by address. */
  readonly listedPullRequests: ReadonlySet<string>;
}) {
  const { t } = useI18n();
  const repositories = sessionRepositoriesOf(session);
  if (work.error && !isApiError(work.error, "NOT_FOUND")) {
    return (
      <section aria-label={t("session.github.title")} className="min-w-0">
        <LoadFailure error={work.error} onRetry={() => void work.refetch()} />
      </section>
    );
  }
  const groups = workRows(work.data, listedPullRequests);
  if (repositories.length === 0 || groups.length === 0) return null;
  const names: Names = new Map(
    repositories.flatMap((repository) =>
      repository.id === null ? [] : [[repository.id, repository.name] as const],
    ),
  );
  return (
    <section aria-label={t("session.github.title")} className="min-w-0">
      <OutputRows>
        {groups.map(([key, group]) => (
          <BranchGroup key={key} rows={group} names={names} />
        ))}
      </OutputRows>
    </section>
  );
}
