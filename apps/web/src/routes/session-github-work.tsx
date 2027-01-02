import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  ListSessionPushesResponse,
  SessionDetail,
  SessionPush,
  SessionPushFoundReason,
  SessionPushUpdateReason,
} from "@werft-ai/contracts";
import { queryKeysOf, sessionPushesQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { sessionRepositoriesOf } from "@werft-ai/react/components";
import {
  Button,
  Code,
  Link,
  RefusalNote,
  RelativeTime,
  Text,
} from "@werft-ai/ui";
import { Tag, Upload } from "lucide-react";
import { useState } from "react";
import { LoadFailure } from "../components/load-failure.tsx";
import { Ghost, SameWidth } from "../components/same-width.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { OutputRow, OutputRows } from "./session-output-row.tsx";

const HEAD = "refs/heads/";
const TAG = "refs/tags/";

/** A ref by the name people use. */
function refName(ref: string): string {
  const prefix = [HEAD, TAG].find((kind) => ref.startsWith(kind)) ?? "";
  return ref.slice(prefix.length);
}

/**
 * An earlier release named the branch `agent/<session uuid>`, and its pushes are
 * still listed; the full uuid says nothing the first block does not, so the
 * name is cut there and the whole one is the hover title.
 */
function shortRef(name: string): string {
  return name.replace(/^(agent\/[0-9a-f]{8})[0-9a-f-]{20,}$/i, "$1…");
}

/** The reasons Werft gives; any other is GitHub's own words. */
const REASON_KEY = {
  server_updated: "session.github.reason.serverUpdated",
  pull_request_not_opened: "session.github.reason.pullRequestNotOpened",
  pull_request_unknown: "session.github.reason.pullRequestUnknown",
  not_on_github: "session.github.reason.notOnGithub",
  said_by_person: "session.github.reason.saidByPerson",
} as const satisfies Record<
  SessionPushUpdateReason | SessionPushFoundReason,
  MessageKey
>;

const isKnownReason = (reason: string): reason is keyof typeof REASON_KEY =>
  Object.hasOwn(REASON_KEY, reason);

const LATER_KEY = {
  pushed: "session.github.later.pushed",
  refused: "session.github.later.refused",
} as const satisfies Record<
  NonNullable<SessionPush["later_answer"]>,
  MessageKey
>;

/** Pushes by repository and ref, newest group first, each newest first. */
function groupsOf(pushes: readonly SessionPush[]): [string, SessionPush[]][] {
  const groups = new Map<string, SessionPush[]>();
  for (const push of pushes) {
    const key = `${push.repository_id}\n${push.ref}`;
    groups.set(key, [...(groups.get(key) ?? []), push]);
  }
  return [...groups];
}

type Names = ReadonlyMap<string, string | null>;

/** For a push GitHub could not be asked about: a person looks and says. */
function SayHowItEnded({ push }: { readonly push: SessionPush }) {
  const { t } = useI18n();
  const sessionId = push.session_id;
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const queryKey = queryKeysOf(client).sessionPushes(sessionId);
  const end = useMutation<ListSessionPushesResponse, ApiError, boolean>({
    mutationFn: (pushed) =>
      unwrap(
        client.POST("/v1/sessions/{id}/pushes/{push_id}/end", {
          params: { path: { id: sessionId, push_id: push.id } },
          body: { pushed },
        }),
      ) as Promise<ListSessionPushesResponse>,
    onSuccess: (listed) => queryClient.setQueryData(queryKey, listed),
    // Another person may have said it first.
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
  return (
    <span className="flex min-w-0 flex-col gap-2">
      <Text as="span" variant="meta" data-slot="output-row-note">
        {t("session.github.unconfirmed.choose")}
      </Text>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex gap-2">
          {([true, false] as const).map((pushed) => (
            <Button
              key={String(pushed)}
              type="button"
              variant="outline"
              size="sm"
              disabled={end.isPending}
              onClick={() => end.mutate(pushed)}
            >
              {t(
                pushed
                  ? "session.github.unconfirmed.pushed"
                  : "session.github.unconfirmed.refused",
              )}
            </Button>
          ))}
        </span>
        {push.url ? (
          <Link
            href={push.url}
            target="_blank"
            newTabLabel={t("github.newTab")}
            className="text-caption"
          >
            {t("session.changes.openOnGitHub")}
          </Link>
        ) : null}
      </span>
      <RefusalNote>{end.error && t(errorKey(end.error.code))}</RefusalNote>
    </span>
  );
}

function RefGroup({
  pushes,
  names,
}: {
  readonly pushes: readonly SessionPush[];
  readonly names: Names;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [latest, ...earlier] = pushes;
  const hide = t("session.github.hideEarlier");
  const show = t("session.github.showEarlier", { count: earlier.length });
  const render = (push: SessionPush) => (
    <PushRow key={push.id} push={push} names={names} />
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
            <SameWidth alike={<Ghost text={open ? show : hide} />}>
              {open ? hide : show}
            </SameWidth>
          </Button>
        </li>
      )}
      {open ? earlier.map(render) : null}
    </>
  );
}

function PushRow({
  push,
  names,
}: {
  readonly push: SessionPush;
  readonly names: Names;
}) {
  const { t, locale } = useI18n();
  const { commit, later_answer: later, reason, state } = push;
  const name = refName(push.ref);
  const refused = state === "refused";
  // A push with no commit removed the ref; one refused before it had one too
  // has none.
  const said =
    state === "pushed" && commit === null
      ? "session.github.state.deleted"
      : (`session.github.state.${state}` as const);
  return (
    <OutputRow
      data-push-state={state}
      icon={push.ref.startsWith(TAG) ? Tag : Upload}
      iconTone={refused ? "text-[var(--werft-tone-danger-fg)]" : undefined}
      title={
        <span title={name}>
          {`${names.get(push.repository_id) ?? push.repository_id} ← ${shortRef(name)}`}
        </span>
      }
      meta={
        <>
          <span>{t(said)}</span>
          {commit === null ? null : (
            <>
              <span aria-hidden="true"> · </span>
              <Code title={commit}>{commit.slice(0, 7)}</Code>
            </>
          )}
          <span aria-hidden="true"> · </span>
          <RelativeTime value={push.sent_at} locale={locale} />
        </>
      }
      note={
        push.unconfirmed ? (
          push.endable ? (
            <SayHowItEnded push={push} />
          ) : (
            <Text as="span" variant="meta" data-slot="output-row-note">
              {t("session.github.unconfirmed")}
            </Text>
          )
        ) : reason === null && later === undefined ? null : (
          <Text
            as="span"
            variant="meta"
            data-slot="output-row-note"
            role={refused && later === undefined ? "alert" : undefined}
          >
            {[
              // What GitHub did not have then, it answered since that it took.
              reason === null || (later && reason === "not_on_github")
                ? null
                : isKnownReason(reason)
                  ? t(REASON_KEY[reason])
                  : reason,
              later === undefined ? null : t(LATER_KEY[later]),
              later === "pushed" && commit !== null && !push.ref.startsWith(TAG)
                ? t("session.github.later.openable")
                : null,
            ]
              .filter((text) => text !== null)
              .join(" ")}
          </Text>
        )
      }
    />
  );
}

export function useSessionGitHubWork(session: SessionDetail) {
  const { client } = useWerft();
  // A session may hold only attached repositories, with none of its own.
  return useQuery(
    sessionPushesQuery(client, session.id, {
      enabled: sessionRepositoriesOf(session).length > 0,
    }),
  );
}

/** How many rows the pushes add to the outputs tab; undefined until read. */
export function gitHubWorkCount(
  work: ReturnType<typeof useSessionGitHubWork>,
): number | undefined {
  if (work.data) return groupsOf(work.data.items).length;
  return work.isPending && work.fetchStatus === "idle" ? 0 : undefined;
}

/**
 * What the session pushed, as rows of the outputs tab: one per branch or tag,
 * its newest push, with the earlier ones behind a toggle.
 */
export function SessionGitHubWork({
  session,
  work,
}: {
  readonly session: SessionDetail;
  readonly work: ReturnType<typeof useSessionGitHubWork>;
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
  const groups = groupsOf(work.data?.items ?? []);
  if (repositories.length === 0 || groups.length === 0) return null;
  const names: Names = new Map(
    repositories.flatMap((repository) =>
      repository.id === null ? [] : [[repository.id, repository.name] as const],
    ),
  );
  return (
    <section aria-label={t("session.github.title")} className="min-w-0">
      <OutputRows>
        {groups.map(([key, pushes]) => (
          <RefGroup key={key} pushes={pushes} names={names} />
        ))}
      </OutputRows>
    </section>
  );
}
