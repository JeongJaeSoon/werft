import { useQuery } from "@tanstack/react-query";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  ListSessionCheckpointsResponse,
  ListSessionGitHubRefusalsResponse,
  ListSessionOutputsResponse,
  SessionCheckpoint,
  SessionDetail,
  SessionGitHubAttribution,
  SessionOutcome,
} from "@werft-ai/contracts";
import { queryKeysOf, sessionOutcomesQuery } from "@werft-ai/core";
import { useKeptFailure, useWerft } from "@werft-ai/react";
import type { SessionOutputsSummary } from "@werft-ai/react/blocks";
import {
  githubRefusalBy,
  sessionRepositoriesOf,
} from "@werft-ai/react/components";
import {
  DiffStat,
  formatBytes,
  Link,
  RelativeTime,
  RowAction,
  RowMenu,
  RowMenuLink,
  Section,
  Text,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@werft-ai/ui";
import {
  Ban,
  Download,
  FileCode,
  FileText,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Lock,
  MessageSquare,
} from "lucide-react";
import { useEffect } from "react";
import { LoadFailure } from "../components/load-failure.tsx";
import { SECTION_BODY } from "../components/section-body.ts";
import { gitHubRefusalLabel, useI18n } from "../i18n/i18n.tsx";
import {
  OUT_FILES_ID,
  SessionAchievements,
  useSessionAchievements,
} from "./session-achievements.tsx";
import {
  gitHubWorkCount,
  SessionGitHubWork,
  useSessionGitHubWork,
} from "./session-github-work.tsx";
import { OutputRow, OutputRows } from "./session-output-row.tsx";

function useSessionOutputs(session: SessionDetail) {
  const { client } = useWerft();
  return useQuery({
    // A new checkpoint is a new list.
    queryKey: [
      ...queryKeysOf(client).session(session.id),
      "outputs",
      session.checkpoint_revision,
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/outputs", {
          params: { path: { id: session.id } },
        }),
      ) as Promise<ListSessionOutputsResponse>,
    enabled: session.checkpoint_revision !== null,
  });
}

// A session with only attached repositories has pushes and pull requests too.
const hasRepository = (session: SessionDetail) =>
  sessionRepositoriesOf(session).length > 0;

// GitHub changes a pull request after the session has stopped, and the
// server's refresher reads it once a minute, so no session event says when.
const REFUSALS_REFETCH_MS = 60_000;

function useSessionOutcomes(session: SessionDetail) {
  const { client } = useWerft();
  return useQuery({
    ...sessionOutcomesQuery(client, session.id),
    enabled: hasRepository(session),
  });
}

type PullRequestOutcome = Extract<
  SessionOutcome,
  { type: "github_pull_request" }
>;
type ReviewOutcome = Extract<SessionOutcome, { type: "github_review" }>;

/**
 * `owner/name#7` from the outcome's URL (a review's is its pull request's,
 * with a fragment); the repository id otherwise.
 */
function pullRequestName(outcome: SessionOutcome, number: string): string {
  const [, owner, name] = new URL(outcome.url).pathname.split("/");
  const repository =
    owner && name ? `${owner}/${name}` : (outcome.repository_id ?? "");
  return `${repository}#${number}`;
}

const STATE_TONE = {
  open: "text-[var(--werft-tone-success-fg)]",
  merged: "text-[var(--werft-tone-progress-fg)]",
  closed: "text-muted-foreground",
} as const;

/** A ⋯ menu that opens the pull request or review on GitHub. */
function OutcomeMenu({
  outcome,
  name,
}: {
  readonly outcome: SessionOutcome;
  readonly name: string;
}) {
  const { t } = useI18n();
  return (
    <RowMenu label={t("session.changes.menu", { name })}>
      {(close) => (
        <RowMenuLink
          href={outcome.url}
          newTabLabel={t("github.newTab")}
          onSelect={() => void close()}
        >
          {t("session.changes.openOnGitHub")}
        </RowMenuLink>
      )}
    </RowMenu>
  );
}

/** The title of a pull request or review, opening it on GitHub. */
function OutcomeTitle({
  outcome,
  title,
}: {
  readonly outcome: SessionOutcome;
  readonly title: string;
}) {
  return (
    <Link
      href={outcome.url}
      target="_blank"
      rel="noreferrer"
      variant="table"
      className="font-medium text-foreground hover:underline"
      title={title}
    >
      {title}
    </Link>
  );
}

/**
 * One pull request: its title, then its number, lines changed and state.
 * The files themselves are on GitHub; the API keeps only their count.
 */
function PullRequestRow({ outcome }: { readonly outcome: PullRequestOutcome }) {
  const { t } = useI18n();
  const { additions, deletions, title } = outcome.metadata;
  const number = outcome.external_id ?? "";
  const name = title || pullRequestName(outcome, number);
  const icon =
    outcome.state === "merged"
      ? GitMerge
      : outcome.state === "closed"
        ? GitPullRequestClosed
        : GitPullRequest;
  return (
    <OutputRow
      icon={icon}
      iconTone={STATE_TONE[outcome.state]}
      title={<OutcomeTitle outcome={outcome} title={name} />}
      meta={
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2">
          <span>{pullRequestName(outcome, number)}</span>
          {additions === null || deletions === null ? null : (
            <DiffStat additions={additions} deletions={deletions} />
          )}
          <span>{t(`session.outcomes.state.${outcome.state}`)}</span>
        </span>
      }
      note={
        outcome.check_error === null ? null : (
          <Text as="span" variant="meta">
            {t(`session.outcomes.checkError.${outcome.check_error}`)}
          </Text>
        )
      }
      aside={<OutcomeMenu outcome={outcome} name={name} />}
    />
  );
}

function ReviewRow({
  outcome,
  session,
}: {
  readonly outcome: ReviewOutcome;
  readonly session: SessionDetail;
}) {
  const { t } = useI18n();
  const { number, event, opened_by_session_id } = outcome.metadata;
  const name = `${pullRequestName(outcome, String(number))} ${t("session.outcomes.kind.review")}`;
  return (
    <OutputRow
      icon={MessageSquare}
      title={<OutcomeTitle outcome={outcome} title={name} />}
      meta={
        <>
          {t(`session.outcomes.event.${event}`)}
          {opened_by_session_id !== null && opened_by_session_id !== session.id
            ? ` · ${t("session.outcomes.otherSessionPullRequest")}`
            : null}
        </>
      }
      aside={<OutcomeMenu outcome={outcome} name={name} />}
    />
  );
}

/** The session's pull requests and reviews, a row each. */
function SessionPullRequests({
  session,
  outcomes,
}: {
  readonly session: SessionDetail;
  readonly outcomes: ReturnType<typeof useSessionOutcomes>;
}) {
  const { t } = useI18n();
  const error = useKeptFailure(outcomes, session.id);
  if (!hasRepository(session)) return null;
  const failed = error && !isApiError(error, "NOT_FOUND");
  const items = outcomes.data?.items ?? [];
  const kept = items.length > 0;
  if (!failed && !kept) return null;
  return (
    <section aria-label={t("session.changes.title")} className="min-w-0">
      {failed ? (
        <LoadFailure
          error={error}
          kept={kept}
          stale={kept ? t("session.outputs.stale") : undefined}
          onRetry={() => void outcomes.refetch()}
        />
      ) : null}
      {kept ? (
        <OutputRows>
          {items.map((outcome) =>
            outcome.type === "github_review" ? (
              <ReviewRow key={outcome.id} outcome={outcome} session={session} />
            ) : (
              <PullRequestRow key={outcome.id} outcome={outcome} />
            ),
          )}
        </OutputRows>
      ) : null}
    </section>
  );
}

/** One changed file, summed over the checkpoints it changed in. */
interface ChangedFile {
  readonly path: string;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly binary: boolean;
  readonly untracked: boolean;
}

interface ChangedFiles {
  readonly files: readonly ChangedFile[];
  /** Some checkpoint named fewer files than it changed, or one was not read. */
  readonly partial: boolean;
}

const CHECKPOINT_READ_LIMIT = 50;
// Past this many pages the oldest checkpoints are left out, and said so.
const CHECKPOINT_READ_PAGES = 20;

/**
 * The files the session changed: every checkpoint from the current one back
 * through its parents, each file's lines summed across them, a rename carrying
 * the earlier lines to its new path. A retired checkpoint is not in that line.
 */
export function changedFilesOf(
  items: readonly SessionCheckpoint[],
  current: number | null,
  complete: boolean,
): ChangedFiles {
  const byRevision = new Map(items.map((item) => [item.revision, item]));
  const line: SessionCheckpoint[] = [];
  let partial = false;
  for (let at = current; at !== null; ) {
    const item = byRevision.get(at);
    if (item === undefined) {
      partial = !complete || partial;
      break;
    }
    line.push(item);
    at = item.parent_revision;
  }
  let files = new Map<string, ChangedFile>();
  for (const item of line.reverse()) {
    if (item.changes === null) continue;
    // The tab says why the withheld ones are missing.
    const { more_files, withheld } = item.changes;
    if (more_files > (withheld?.files ?? 0)) partial = true;
    for (const change of item.changes.files) {
      const moved = change.previous_path;
      const before =
        (moved === null ? undefined : files.get(moved)) ??
        files.get(change.path);
      if (moved !== null && files.has(moved)) {
        // A renamed file keeps its place under its new path.
        files = new Map(
          [...files].map(([path, file]) =>
            path === moved ? [change.path, file] : [path, file],
          ),
        );
      }
      const counted =
        change.additions !== null &&
        change.deletions !== null &&
        (before === undefined || before.additions !== null);
      files.set(change.path, {
        path: change.path,
        additions: counted
          ? (before?.additions ?? 0) + (change.additions ?? 0)
          : null,
        deletions: counted
          ? (before?.deletions ?? 0) + (change.deletions ?? 0)
          : null,
        binary: change.binary,
        untracked: change.untracked && (before?.untracked ?? true),
      });
    }
  }
  return {
    // In the order the session first changed them.
    files: [...files.values()],
    partial,
  };
}

function useChangedFiles(session: SessionDetail) {
  const { client } = useWerft();
  return useQuery({
    // A new checkpoint is a new list.
    queryKey: [
      ...queryKeysOf(client).session(session.id),
      "changed-files",
      session.checkpoint_revision,
    ],
    queryFn: async (): Promise<ChangedFiles> => {
      const items: SessionCheckpoint[] = [];
      let current: number | null = null;
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page = (await unwrap(
          client.GET("/v1/sessions/{id}/checkpoints", {
            params: {
              path: { id: session.id },
              query: {
                limit: CHECKPOINT_READ_LIMIT,
                ...(cursor ? { cursor } : {}),
              },
            },
          }),
        )) as ListSessionCheckpointsResponse;
        if (pages === 0) current = page.current_revision;
        items.push(...page.items);
        cursor = page.next_cursor;
        pages += 1;
        // The line is read back to its first checkpoint: nothing older
        // belongs to it.
        if (lineRead(items, current)) break;
      } while (cursor && pages < CHECKPOINT_READ_PAGES);
      return changedFilesOf(items, current, cursor === null);
    },
    enabled: session.checkpoint_revision !== null,
  });
}

/** The current checkpoint's line reaches a first checkpoint among these. */
function lineRead(
  items: readonly SessionCheckpoint[],
  current: number | null,
): boolean {
  const byRevision = new Map(items.map((item) => [item.revision, item]));
  for (let at = current; at !== null; ) {
    const item = byRevision.get(at);
    if (item === undefined) return false;
    at = item.parent_revision;
  }
  return true;
}

function ChangedFileRow({ file }: { readonly file: ChangedFile }) {
  const { t } = useI18n();
  return (
    <OutputRow
      icon={FileCode}
      title={<span title={file.path}>{file.path}</span>}
      meta={
        file.additions !== null && file.deletions !== null ? (
          <DiffStat additions={file.additions} deletions={file.deletions} />
        ) : file.binary ? (
          t("session.outputs.binary")
        ) : (
          t("session.outputs.untracked")
        )
      }
    />
  );
}

/** The files the session changed in its workspace, a row each. */
function SessionChangedFiles({
  session,
  changed,
}: {
  readonly session: SessionDetail;
  readonly changed: ReturnType<typeof useChangedFiles>;
}) {
  const { t } = useI18n();
  const error = useKeptFailure(changed, `changed:${session.id}`);
  const files = changed.data?.files ?? [];
  const failed = error && !isApiError(error, "NOT_FOUND");
  const partial = changed.data?.partial === true;
  if (!failed && files.length === 0 && !partial) return null;
  return (
    <section aria-label={t("session.outputs.changedFiles")} className="min-w-0">
      {failed ? (
        <LoadFailure
          error={error}
          kept={files.length > 0}
          stale={files.length > 0 ? t("session.outputs.stale") : undefined}
          onRetry={() => void changed.refetch()}
        />
      ) : null}
      {files.length > 0 ? (
        <OutputRows>
          {files.map((file) => (
            <ChangedFileRow key={file.path} file={file} />
          ))}
        </OutputRows>
      ) : null}
      {partial ? (
        <Text variant="meta" className="py-2">
          {t("session.outputs.changedFilesPartial")}
        </Text>
      ) : null}
    </section>
  );
}

function useSessionGitHubRefusals(session: SessionDetail) {
  const { client } = useWerft();
  return useQuery({
    queryKey: [...queryKeysOf(client).session(session.id), "github-refusals"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/github/refusals", {
          params: { path: { id: session.id } },
        }),
      ) as Promise<ListSessionGitHubRefusalsResponse>,
    enabled: hasRepository(session),
    refetchInterval: REFUSALS_REFETCH_MS,
  });
}

const REFUSED_BY = {
  policy: "session.refusals.by.policy",
  platform: "session.refusals.by.platform",
  github: "session.refusals.by.github",
} as const;

/** The session's latest GitHub gate refusals: why, for what, by whom, and when. */
function SessionGitHubRefusals({
  session,
}: {
  readonly session: SessionDetail;
}) {
  const { t, locale } = useI18n();
  const refusals = useSessionGitHubRefusals(session);
  const error = useKeptFailure(refusals, `refusals:${session.id}`);
  const items = refusals.data?.items ?? [];
  if (!hasRepository(session)) return null;
  // A list never read, or read empty, is not shown as none once a read
  // fails; refusals already shown stay under the failure. A session gone
  // from view is the detail screen's to report.
  const failed = error && !isApiError(error, "NOT_FOUND");
  const kept = items.length > 0;
  if (!failed && !kept) return null;
  return (
    <Section className="min-w-0" title={t("session.refusals.title")}>
      <div className={SECTION_BODY}>
        {failed ? (
          <LoadFailure
            error={error}
            kept={kept}
            stale={kept ? t("session.outputs.stale") : undefined}
            onRetry={() => void refusals.refetch()}
          />
        ) : null}
        {kept ? (
          <OutputRows>
            {items.map((refusal) => (
              <OutputRow
                key={refusal.receipt_id}
                icon={Ban}
                title={
                  <span className="block whitespace-normal">
                    {gitHubRefusalLabel(t, refusal.reason_code)}
                  </span>
                }
                meta={
                  <>
                    {t(`agentGitHub.purpose.${refusal.purpose}`)}
                    {" · "}
                    {t(REFUSED_BY[githubRefusalBy(refusal.reason_code)])}
                    {" · "}
                    <RelativeTime value={refusal.created_at} locale={locale} />
                  </>
                }
              />
            ))}
          </OutputRows>
        ) : null}
      </div>
    </Section>
  );
}

/** A list's length: 0 when it is not read for this session, unknown until it answers. */
function listed(query: {
  readonly data?: { readonly items: readonly unknown[] } | undefined;
  readonly isPending: boolean;
  readonly fetchStatus: string;
}): number | undefined {
  if (query.data) return query.data.items.length;
  return query.isPending && query.fetchStatus === "idle" ? 0 : undefined;
}

const WITHHELD = {
  session_request: {
    why: "session.outputs.withheld.session_request",
    files: "session.outputs.withheld.session_request.files",
  },
  later_request: {
    why: "session.outputs.withheld.later_request",
    files: "session.outputs.withheld.later_request.files",
  },
  copied_request: {
    why: "session.outputs.withheld.copied_request",
    files: "session.outputs.withheld.copied_request.files",
  },
  source_emptied: {
    why: "session.outputs.withheld.source_emptied",
    files: "session.outputs.withheld.source_emptied.files",
  },
  earlier_thread: {
    why: "session.outputs.withheld.earlier_thread",
    files: "session.outputs.withheld.earlier_thread.files",
  },
} as const;

/**
 * The outputs tab, one list: the files the session changed, its pull
 * requests and reviews, its pushes, then its `out/` files; achievements and
 * GitHub refusals under them. Without a repository the `out/` files are what
 * the session was for, so they come first. Reports what the tab's count shows: every row.
 */
export function SessionOutputsPanel({
  session,
  onSummary,
}: {
  readonly session: SessionDetail;
  readonly onSummary?: (summary: SessionOutputsSummary) => void;
}) {
  const { t } = useI18n();
  const outcomes = useSessionOutcomes(session);
  const achievements = useSessionAchievements(session);
  const outputs = useSessionOutputs(session);
  const refusals = useSessionGitHubRefusals(session);
  const changed = useChangedFiles(session);
  const work = useSessionGitHubWork(session);
  // Every list the tab shows, refusals too: a refused push often leaves
  // nothing else, and a red 0 is no badge at all.
  const lengths = [
    listed({ ...changed, data: changed.data && { items: changed.data.files } }),
    listed(outcomes),
    gitHubWorkCount(work),
    listed(achievements),
    listed(outputs),
    listed(refusals),
  ];
  const count = lengths.includes(undefined)
    ? undefined
    : lengths.reduce<number>((sum, length) => sum + (length ?? 0), 0);
  const refused = (refusals.data?.items.length ?? 0) > 0;
  useEffect(() => onSummary?.({ count, refused }), [onSummary, count, refused]);
  const files = <SessionOutputs session={session} />;
  const repository = hasRepository(session);
  const withheld = outputs.data?.withheld ?? null;
  return (
    <>
      {/* One list across its parts: a line under every row but the last. */}
      <div className="flex min-w-0 flex-col [&>:last-child_li:last-child]:border-b-0">
        {repository ? null : files}
        <SessionChangedFiles session={session} changed={changed} />
        <SessionPullRequests session={session} outcomes={outcomes} />
        <SessionGitHubWork session={session} work={work} />
        {repository ? files : null}
        {withheld === null ? null : (
          <OutputRows>
            <OutputRow
              icon={Lock}
              title={
                <span className="block whitespace-normal font-normal text-muted-foreground">
                  {t(WITHHELD[withheld].why)}
                </span>
              }
              meta={t(WITHHELD[withheld].files)}
            />
          </OutputRows>
        )}
      </div>
      <SessionAchievements session={session} />
      <SessionGitHubRefusals session={session} />
      <SessionAttribution session={session} />
      {/* Only once every list answered empty: a slow or failed one is not "none". */}
      {count === 0 && withheld === null ? (
        <Text variant="meta">{t("session.outputs.empty")}</Text>
      ) : null}
    </>
  );
}

/**
 * Whom the session's commits name besides the App. Shown only for a session
 * with a repository whose commits name someone or the App alone; a failed read
 * leaves the line out, as the outputs do not depend on it.
 */
function SessionAttribution({ session }: { readonly session: SessionDetail }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const attribution = useQuery({
    queryKey: [
      ...queryKeysOf(client).session(session.id),
      "github-attribution",
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/github/attribution", {
          params: { path: { id: session.id } },
        }),
      ) as Promise<SessionGitHubAttribution>,
    enabled: hasRepository(session),
  });
  const data = attribution.data;
  if (!hasRepository(session) || data === undefined) return null;
  if (data.attribution === "co_author" && data.login !== null) {
    return (
      <Text variant="meta">
        {t("session.attribution.coAuthor", { login: data.login })}
      </Text>
    );
  }
  return data.attribution === "app_only" ? (
    <Text variant="meta">{t("session.attribution.appOnly")}</Text>
  ) : null;
}

/**
 * The files the session left under `out/` at its latest checkpoint, a row
 * each with its size and a download; nothing without any.
 */
function SessionOutputs({ session }: { readonly session: SessionDetail }) {
  const { t, locale } = useI18n();
  const outputs = useSessionOutputs(session);
  const error = useKeptFailure(outputs, session.id);
  const items = outputs.data?.items ?? [];
  // A session gone from view is the detail screen's to report.
  const failed = error && !isApiError(error, "NOT_FOUND");
  // The latest checkpoint's manifest is gone or damaged: asking again reads
  // the same one. A store that cannot be reached answers 503 instead.
  const lasting = failed && isApiError(error, "CHECKPOINT_UNAVAILABLE");
  const retry = () => void outputs.refetch();
  const noRecord = <Text variant="meta">{t("session.outputs.noRecord")}</Text>;

  if (failed && items.length === 0) {
    return lasting ? noRecord : <LoadFailure error={error} onRetry={retry} />;
  }
  if (items.length === 0) return null;
  return (
    <section
      id={OUT_FILES_ID}
      aria-label={t("session.outputs.count", { count: items.length })}
      className="flex min-w-0 flex-col"
    >
      {lasting ? (
        noRecord
      ) : failed ? (
        <LoadFailure
          error={error}
          kept
          stale={t("session.outputs.stale")}
          onRetry={retry}
        />
      ) : null}
      <OutputRows>
        {items.map((item) => {
          const name = item.path.replace(/^out\//, "");
          return (
            <OutputRow
              key={item.path}
              icon={FileText}
              title={<span title={item.path}>{name}</span>}
              meta={
                item.expired
                  ? t("session.outputs.expired", {
                      size: formatBytes(item.bytes, locale),
                    })
                  : item.omitted !== null
                    ? t("session.outputs.tooLarge")
                    : // A text file names its lines; an uncounted one its size.
                      item.lines == null
                      ? formatBytes(item.bytes, locale)
                      : item.lines === 1
                        ? t("session.outputs.lines.one")
                        : t("session.outputs.lines", {
                            count: item.lines.toLocaleString(locale),
                          })
              }
              aside={
                item.omitted === null && !item.expired ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <RowAction asChild size="icon-sm">
                        <Link
                          href={`/v1/sessions/${encodeURIComponent(session.id)}/outputs/${encodeURIComponent(item.path)}`}
                          download={name.slice(name.lastIndexOf("/") + 1)}
                          aria-label={t("session.outputs.download", {
                            name,
                          })}
                        >
                          <Download className="size-3.5" aria-hidden="true" />
                        </Link>
                      </RowAction>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t("session.outputs.download", { name })}
                    </TooltipContent>
                  </Tooltip>
                ) : null
              }
            />
          );
        })}
      </OutputRows>
    </section>
  );
}
