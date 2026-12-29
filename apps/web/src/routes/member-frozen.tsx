import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AdminClosePullRequestsResponse,
  FrozenSession,
  ListFrozenSessionsResponse,
} from "@werft-ai/contracts";
import { ENDED_ADMISSION_STATES } from "@werft-ai/core";
import { useAdminTerminateSession, useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RowAction,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
  Textarea,
  Link as TextLink,
} from "@werft-ai/ui";
import { useId, useRef, useState } from "react";

import {
  agentsQuery,
  memberSummariesQuery,
  scopedKey,
} from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { FormError } from "../components/auth-page.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";

// The contract's; the web takes contracts as types only.
const REASON_MAX = 1000;
const LIST_MAX = 200;

const RESULT = {
  closed: "members.frozen.result.closed",
  merged: "members.frozen.result.merged",
  open: "members.frozen.result.open",
} as const;

type CloseResult = AdminClosePullRequestsResponse["pull_requests"][number];

/**
 * Left open as the session was no longer frozen: the server says of no other
 * whether to try again. One older than both fields sends no address either.
 */
const leftByRelease = ({ state, retryable, url }: CloseResult) =>
  state === "open" && retryable === undefined && url !== undefined;

type Asking =
  | { readonly kind: "end"; readonly session: FrozenSession }
  | { readonly kind: "close"; readonly session: FrozenSession };

/** `https://github.com/acme/app/pull/7` reads as `acme/app #7`. */
const pullRequestName = ({ url, number }: { url: string; number: number }) =>
  `${new URL(url).pathname.split("/").slice(1, 3).join("/")} #${number}`;

/** A disabled member's frozen sessions: ids and states, never what they hold. */
export function MemberFrozenScreen() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const manages = useHasPermission("member.manage");
  const primary = useMe()?.user?.primary_owner === true;
  const { userId = "" } = useParams({ strict: false });
  const queryKey = scopedKey(client, "frozen-sessions");
  const frozen = useQuery({
    queryKey,
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/frozen-sessions"),
      ) as Promise<ListFrozenSessionsResponse>,
    enabled: manages,
  });
  const member = useQuery({
    ...memberSummariesQuery(client, [userId]),
    enabled: manages,
  }).data?.items[0]?.display_name;
  const agents = useQuery({ ...agentsQuery(client), enabled: manages });
  const [asking, setAsking] = useState<Asking | null>(null);
  // The button that opened the dialog may be gone once it is done.
  const heading = useRef<HTMLHeadingElement>(null);

  if (!manages) return <StatusScreen kind="forbidden" />;

  const items =
    frozen.data?.items.filter((row) => row.departed_user_id === userId) ?? [];
  // `total` leaves ended sessions out, so it cannot tell that rows were cut.
  const truncated = (frozen.data?.items.length ?? 0) >= LIST_MAX;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild={true}>
            <Link to="/members" activeOptions={{ exact: true }}>
              {t("members.tab.members")}
            </Link>
          </PageBreadcrumbLink>
          {member === undefined ? null : <span>{member}</span>}
        </PageBreadcrumb>
        <h2 ref={heading} tabIndex={-1} className="m-0 font-medium text-body">
          {t("members.frozen.title")}
        </h2>
        <Text variant="meta">{t("members.frozen.intro")}</Text>
      </div>
      {frozen.isPending ? (
        <StatusScreen kind="loading" />
      ) : frozen.data === undefined ? (
        <LoadFailure
          error={frozen.error}
          onRetry={() => void frozen.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState className="w-full" title={t("members.frozen.empty")} />
      ) : (
        <TableContainer label={t("members.frozen.title")} framed>
          <Table aria-label={t("members.frozen.title")} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={1}>
                  {t("members.frozen.column.session")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("members.frozen.column.agent")}
                </TableHead>
                <TableHead scope="col" ratio={0} variant="nowrap">
                  {t("members.frozen.column.status")}
                </TableHead>
                <TableHead scope="col" ratio={0} variant="nowrap">
                  {t("members.frozen.column.created")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("members.frozen.column.pullRequests")}
                </TableHead>
                <TableHead scope="col" ratio={0} variant="actions">
                  <span className="sr-only">{t("members.column.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((row) => (
                <TableRow key={row.session_id} className={PHONE_ROW}>
                  <TableCell
                    className={`${PHONE_LINE} whitespace-normal wrap-anywhere`}
                  >
                    <code>{row.session_id}</code>
                  </TableCell>
                  <TableCell keepOnPhone className={PHONE_LINE}>
                    {agents.data?.items.find(({ id }) => id === row.agent_id)
                      ?.name ?? "—"}
                  </TableCell>
                  <TableCell
                    keepOnPhone
                    variant="nowrap"
                    className={PHONE_LINE}
                  >
                    {ENDED_ADMISSION_STATES.includes(row.admission_state) ? (
                      <StatusText status="done">
                        {t("members.frozen.ended")}
                      </StatusText>
                    ) : (
                      <StatusText status="wait">
                        {t("members.frozen.state")}
                      </StatusText>
                    )}
                  </TableCell>
                  <TableCell
                    keepOnPhone
                    variant="nowrap"
                    className={PHONE_LINE}
                    data-label={t("members.frozen.column.created")}
                  >
                    <TableTime value={row.created_at} locale={locale} />
                  </TableCell>
                  <TableCell keepOnPhone className={PHONE_LINE}>
                    {row.open_pull_requests.length === 0
                      ? "—"
                      : row.open_pull_requests.map((pull) => (
                          <TextLink
                            key={pull.url}
                            className="block"
                            href={pull.url}
                            target="_blank"
                            newTabLabel={t("members.frozen.newTab")}
                          >
                            {pullRequestName(pull)}
                          </TextLink>
                        ))}
                  </TableCell>
                  <TableCell
                    keepOnPhone
                    variant="actions"
                    className={`${PHONE_LINE} max-md:text-left`}
                  >
                    <span className="inline-flex gap-2">
                      {ENDED_ADMISSION_STATES.includes(
                        row.admission_state,
                      ) ? null : (
                        <RowAction
                          variant="danger"
                          aria-label={t("members.frozen.endFor", {
                            id: row.session_id,
                          })}
                          onClick={() =>
                            setAsking({ kind: "end", session: row })
                          }
                        >
                          {t("members.frozen.end")}
                        </RowAction>
                      )}
                      {row.open_pull_requests.length === 0 ? null : (
                        <RowAction
                          variant="danger"
                          aria-label={t("members.frozen.closeFor", {
                            id: row.session_id,
                          })}
                          onClick={() =>
                            setAsking({ kind: "close", session: row })
                          }
                        >
                          {t("members.frozen.close")}
                        </RowAction>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {truncated ? (
        <Text variant="meta">{t("members.frozen.truncated")}</Text>
      ) : null}
      {primary ? (
        <Button asChild={true} variant="link" className="self-start px-0">
          <Link to="/audit-log/view">{t("members.frozen.audit")}</Link>
        </Button>
      ) : null}
      {asking === null ? null : (
        <ActDialog
          // The list is read again after a refusal, and the next try sends
          // the row as it is then.
          asking={{
            ...asking,
            session:
              items.find(
                (row) => row.session_id === asking.session.session_id,
              ) ?? asking.session,
          }}
          onClose={() => setAsking(null)}
          onDone={() => void queryClient.invalidateQueries({ queryKey })}
          fallbackFocus={() => heading.current}
        />
      )}
    </div>
  );
}

function ActDialog({
  asking: { kind, session },
  onClose,
  onDone,
  fallbackFocus,
}: {
  readonly asking: Asking;
  readonly onClose: () => void;
  readonly onDone: () => void;
  readonly fallbackFocus: () => HTMLElement | null;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const fieldId = useId();
  const hintId = useId();
  const [reason, setReason] = useState("");
  const [blank, setBlank] = useState(false);
  const tooLong = reason.trim().length > REASON_MAX;
  const max = REASON_MAX.toLocaleString(locale);
  const stop = useAdminTerminateSession(session.session_id);
  const [results, setResults] = useState<CloseResult[]>();
  const close = useMutation<
    AdminClosePullRequestsResponse,
    ApiError,
    { justification: string; urls?: string[] }
  >({
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/workspace/sessions/{id}/pull-requests/close", {
          params: { path: { id: session.session_id } },
          body,
        }),
      ) as Promise<AdminClosePullRequestsResponse>,
    // Another try answers for the ones it sent alone.
    onSuccess: ({ pull_requests: answered }) =>
      setResults((before) =>
        before === undefined
          ? answered
          : before.map(
              (pull) => answered.find((one) => one.url === pull.url) ?? pull,
            ),
      ),
    // A lost answer may still have closed some, so the list is read again.
    onSettled: onDone,
  });
  const busy = stop.isPending || close.isPending;
  const again = results?.some(
    (pull) => pull.emergency_stopped || leftByRelease(pull),
  )
    ? []
    : (results ?? []).flatMap(({ state, retryable, url }) =>
        state === "open" && retryable && url ? [url] : [],
      );
  // Refused as a whole, another try is refused too.
  const retries =
    again.length > 0 &&
    (close.error === null ||
      close.error.retryable ||
      close.error.status === 0 ||
      close.error.status >= 500);
  const confirm = () => {
    if (busy) return;
    if (results) {
      if (retries) close.mutate({ justification: reason.trim(), urls: again });
      else onClose();
      return;
    }
    const why = reason.trim();
    if (why === "") {
      setBlank(true);
      return;
    }
    if (tooLong) return;
    if (kind === "close") {
      close.mutate({ justification: why });
      return;
    }
    stop.mutate(
      { revision: session.revision, justification: why },
      {
        onSuccess: () => {
          onDone();
          onClose();
        },
        // The session moved on; the next try needs what it is now.
        onError: onDone,
      },
    );
  };
  const failure = stop.error ?? close.error;
  const title = t(
    kind === "end" ? "members.frozen.endTitle" : "members.frozen.closeTitle",
    { id: session.session_id },
  );

  return (
    <ConfirmDialog
      open={true}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={title}
      consequence={
        // Mounted before the results are, so that they are read out.
        <span aria-live="polite">
          {results ? (
            <CloseResults results={results} />
          ) : (
            <>
              <span className="block">{t("members.frozen.noRead")}</span>
              <span className="block">
                {t(
                  kind === "end"
                    ? "members.frozen.endStops"
                    : "members.frozen.closeOnly",
                )}
              </span>
            </>
          )}
        </span>
      }
      confirmLabel={t(
        results
          ? retries
            ? "common.retry"
            : "members.frozen.done"
          : kind === "end"
            ? "members.frozen.end"
            : "members.frozen.close",
      )}
      cancelLabel={
        results
          ? retries
            ? t("members.frozen.done")
            : null
          : t("common.cancel")
      }
      cancelVariant={results ? "outline" : "ghost"}
      tone={results && !retries ? "default" : "danger"}
      role="alertdialog"
      busy={busy}
      onConfirm={confirm}
      fallbackFocus={fallbackFocus}
    >
      {results ? null : (
        <Field>
          <FieldLabel htmlFor={fieldId}>
            {t("members.frozen.reason")}
          </FieldLabel>
          <Textarea
            id={fieldId}
            rows={3}
            value={reason}
            readOnly={busy}
            required={true}
            aria-describedby={hintId}
            aria-invalid={blank || tooLong ? true : undefined}
            onChange={(event) => {
              setReason(event.target.value);
              setBlank(false);
            }}
          />
          <FieldDescription id={hintId}>
            {t("members.frozen.reasonHint", { max })}
          </FieldDescription>
          <FieldError>
            {blank
              ? t("members.frozen.reasonRequired")
              : tooLong
                ? t("members.frozen.reasonTooLong", { max })
                : null}
          </FieldError>
        </Field>
      )}
      {failure ? <FormError>{t(errorKey(failure.code))}</FormError> : null}
    </ConfirmDialog>
  );
}

/** What became of each pull request; spans, as the dialog's description is a paragraph. */
function CloseResults({
  results,
}: {
  readonly results: readonly CloseResult[];
}) {
  const { t } = useI18n();
  const stopped = results.some((pull) => pull.emergency_stopped);
  return (
    <span className="block text-foreground">
      {results.length === 0 ? t("members.frozen.result.none") : null}
      {stopped ? (
        <span className="block">{t("members.frozen.stopped")}</span>
      ) : null}
      {results.some(leftByRelease) ? (
        <span className="block">{t("members.frozen.released")}</span>
      ) : null}
      {results.map((pull) => (
        <span key={pull.url ?? pull.number} className="block">
          #{pull.number} {t(RESULT[pull.state])}
          {pull.state === "open" &&
          (stopped || pull.retryable === false) &&
          pull.url ? (
            <>
              {" "}
              <TextLink
                underline="always"
                href={pull.url}
                target="_blank"
                newTabLabel={t("members.frozen.newTab")}
              >
                {t("session.changes.openOnGitHub")}
              </TextLink>
            </>
          ) : null}
        </span>
      ))}
    </span>
  );
}
