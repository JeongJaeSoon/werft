import { useQuery } from "@tanstack/react-query";
import { isApiError } from "@werft-ai/client";
import {
  SESSION_PUSH_UPDATE_REASON_VALUES,
  type SessionDetail,
  type SessionPush,
  type SessionPushUpdateReason,
} from "@werft-ai/contracts";
import { sessionPushesQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { sessionRepositoriesOf } from "@werft-ai/react/components";
import { Button, Code, RelativeTime, Text } from "@werft-ai/ui";
import { Tag, Upload } from "lucide-react";
import { useState } from "react";
import { LoadFailure } from "../components/load-failure.tsx";
import { withNodes } from "../components/with-nodes.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { OutputRow, OutputRows } from "./session-output-row.tsx";

const HEAD = "refs/heads/";
const TAG = "refs/tags/";

/** A ref by the name people use. */
function refName(ref: string): string {
  const prefix = [HEAD, TAG].find((kind) => ref.startsWith(kind)) ?? "";
  return ref.slice(prefix.length);
}

/**
 * A session branch is `agent/<session uuid>`; the full uuid says nothing the
 * first block does not, so the name is cut there and the whole one is the
 * hover title.
 */
function shortRef(name: string): string {
  return name.replace(/^(agent\/[0-9a-f]{8})[0-9a-f-]{20,}$/i, "$1…");
}

const UPDATE_REASON_KEY = {
  server_updated: "session.github.reason.serverUpdated",
  pull_request_not_opened: "session.github.reason.pullRequestNotOpened",
  pull_request_unknown: "session.github.reason.pullRequestUnknown",
} as const satisfies Record<SessionPushUpdateReason, MessageKey>;

const isUpdateReason = (reason: string): reason is SessionPushUpdateReason =>
  (SESSION_PUSH_UPDATE_REASON_VALUES as readonly string[]).includes(reason);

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

function PushRow({
  push,
  names,
}: {
  readonly push: SessionPush;
  readonly names: Names;
}) {
  const { t, locale } = useI18n();
  const { commit, reason, state } = push;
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
          <span>
            {withNodes((vars) => t("session.github.at", vars), {
              at: <RelativeTime value={push.sent_at} locale={locale} />,
            })}
          </span>
        </>
      }
      note={
        reason === null ? null : (
          <Text
            as="span"
            variant="meta"
            data-slot="output-row-note"
            role={refused ? "alert" : undefined}
          >
            {isUpdateReason(reason) ? t(UPDATE_REASON_KEY[reason]) : reason}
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
