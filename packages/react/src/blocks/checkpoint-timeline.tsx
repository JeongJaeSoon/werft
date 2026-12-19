import type {
  SessionCheckpoint,
  SessionDetail as SessionDetailData,
  TurnSummary,
} from "@werft-ai/contracts";
import {
  Button,
  Popover,
  PopoverAnchor,
  PopoverContent,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useId, useState } from "react";
import { useSessionCheckpoints } from "../sessions.ts";
import { type BlockText, useBlockText } from "./text.ts";

/** Changed files a detail card names; the rest are counted. */
const CARD_FILES = 5;

interface TimelineProps {
  readonly session: SessionDetailData;
  readonly turns: readonly TurnSummary[] | undefined;
  readonly renderError: (error: unknown, retry: () => void) => ReactNode;
  readonly now: number;
}

/**
 * The session's checkpoints, newest first, ten at a time. Where a line's
 * attempt differs from the next older line's, a join line says whether the
 * new one went on from an earlier revision or began fresh.
 */
export function CheckpointTimeline({
  session,
  turns,
  renderError,
  now,
  held,
}: TimelineProps & { readonly held: ReactNode }) {
  const { t } = useBlockText();
  const titleId = useId();
  const query = useSessionCheckpoints(session.id, true);
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  // The turn list counts from 1, as the steps do.
  const numbers = new Map(
    (turns ?? []).map((turn, index) => [turn.turn_id, index + 1]),
  );
  // A session with no repository reports no counts on any line it has.
  const noRepository =
    session.repository === null &&
    items.length > 0 &&
    items.every((item) => item.changes === null);
  return (
    <section
      aria-labelledby={titleId}
      data-slot="session-checkpoints"
      className="flex min-w-0 flex-col gap-2"
    >
      {held}
      <h2 id={titleId} className="m-0 mt-4 mb-0 font-medium text-control">
        {t("session.checkpoints.title")}
      </h2>
      <Text variant="meta" className="m-0">
        {t("session.checkpoints.hint")}
      </Text>
      {noRepository ? (
        <Text
          variant="meta"
          className="m-0 rounded-control bg-surface-sunken px-3 py-2"
        >
          {t("session.checkpoints.noRepo")}
        </Text>
      ) : null}
      {query.isPending && !query.error ? (
        <Text variant="meta" role="status" className="m-0 py-2">
          {t("sessions.loadingMore")}
        </Text>
      ) : query.error && items.length === 0 ? (
        renderError(query.error, () => void query.refetch())
      ) : items.length === 0 ? (
        <Text variant="meta" className="m-0 py-2">
          {t("session.checkpoints.empty")}
        </Text>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {items.map((item, index) => {
            const older = items[index + 1];
            return (
              <li
                key={item.revision}
                data-slot="checkpoint"
                data-current={item.current ? "" : undefined}
                className="flex min-w-0 flex-col"
              >
                <CheckpointRow
                  item={item}
                  turn={
                    item.turn_id === null
                      ? undefined
                      : numbers.get(item.turn_id)
                  }
                  repository={session.repository !== null}
                  now={now}
                />
                {older !== undefined && older.attempt_id !== item.attempt_id ? (
                  <Text
                    variant="meta"
                    data-slot="checkpoint-join"
                    className="m-0 border-l border-dashed py-1 pl-5"
                  >
                    {item.parent_revision === null
                      ? t("session.checkpoints.fresh")
                      : t("session.checkpoints.resumed", {
                          revision: item.parent_revision,
                        })}
                  </Text>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {query.hasNextPage ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t("session.checkpoints.more")}
          </Button>
        </div>
      ) : null}
      {query.error && items.length > 0
        ? renderError(query.error, () => void query.refetch())
        : null}
    </section>
  );
}

/** "턴 2 · 파일 3개 +9 −1": counts that are zero are left out. */
function figures(
  t: BlockText,
  item: SessionCheckpoint,
  turn: number | undefined,
  repository: boolean,
): string {
  const parts: string[] = [];
  if (turn !== undefined) parts.push(t("session.checkpoints.turn", { turn }));
  const { changes } = item;
  if (changes === null) {
    if (repository) parts.push(t("session.checkpoints.uncounted"));
  } else if (changes.files_changed === 0) {
    parts.push(t("session.checkpoints.noChanges"));
  } else {
    parts.push(
      [
        t("session.checkpoints.files", { count: changes.files_changed }),
        changes.additions > 0 ? `+${changes.additions}` : "",
        changes.deletions > 0 ? `−${changes.deletions}` : "",
      ]
        .filter((part) => part !== "")
        .join(" "),
    );
  }
  return parts.join(" · ");
}

function CheckpointRow({
  item,
  turn,
  repository,
  now,
}: {
  readonly item: SessionCheckpoint;
  readonly turn: number | undefined;
  readonly repository: boolean;
  readonly now: number;
}) {
  const { t, locale } = useBlockText();
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hover || pinned;
  const close = () => {
    setHover(false);
    setPinned(false);
  };
  const status = item.current
    ? t("session.checkpoints.current")
    : item.retired
      ? t("session.checkpoints.retired")
      : null;
  const second = [
    figures(t, item, turn, repository),
    item.collected ? t("session.checkpoints.collected") : "",
  ]
    .filter((part) => part !== "")
    .join(" · ");
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <PopoverAnchor asChild={true}>
        <button
          type="button"
          aria-expanded={open}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") setHover(true);
          }}
          onPointerLeave={() => setHover(false)}
          onFocus={() => setHover(true)}
          onBlur={() => setHover(false)}
          onClick={() => {
            if (pinned) close();
            else setPinned(true);
          }}
          className="flex min-w-0 cursor-pointer flex-col gap-0.5 border-0 bg-transparent py-2 text-left font-[inherit] text-body"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-x-3">
            <Dot current={item.current} retired={item.retired} />
            <span className="font-mono tabular-nums">#{item.revision}</span>
            <TableTime
              value={item.committed_at}
              locale={locale}
              now={now}
              tabIndex={-1}
            />
            {status === null ? null : item.current ? (
              <StatusText status="done">{status}</StatusText>
            ) : (
              <span className="text-muted-foreground">{status}</span>
            )}
          </span>
          {second === "" ? null : (
            <span
              className={`pl-5 text-caption ${
                item.retired ? "text-muted-foreground" : ""
              }`}
            >
              {second}
            </span>
          )}
        </button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="w-85 max-w-[calc(100vw-var(--werft-space-4))]"
      >
        <CheckpointCard item={item} turn={turn} />
      </PopoverContent>
    </Popover>
  );
}

function Dot({
  current,
  retired,
}: {
  readonly current: boolean;
  readonly retired: boolean;
}) {
  const shape = current
    ? "bg-foreground"
    : retired
      ? "border border-muted-foreground"
      : "bg-muted-foreground opacity-50";
  return (
    <span
      data-slot="checkpoint-dot"
      aria-hidden="true"
      className={`size-2 flex-none rounded-full ${shape}`}
    />
  );
}

function CheckpointCard({
  item,
  turn,
}: {
  readonly item: SessionCheckpoint;
  readonly turn: number | undefined;
}) {
  const { t, locale } = useBlockText();
  const { changes } = item;
  const files = changes?.files ?? [];
  const shown = files.slice(0, CARD_FILES);
  const others = (changes?.files_changed ?? 0) - shown.length;
  return (
    <div data-slot="checkpoint-card" className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="font-medium font-mono">#{item.revision}</span>
        {item.current ? (
          <span>{t("session.checkpoints.current")}</span>
        ) : item.retired ? (
          <span>{t("session.checkpoints.retired")}</span>
        ) : null}
      </div>
      <div className="text-muted-foreground">
        <TableTime value={item.committed_at} locale={locale} tabIndex={-1} />
        {turn === undefined
          ? ""
          : ` · ${t("session.checkpoints.turn", { turn })}`}
        {changes === null
          ? ""
          : ` · ${t("session.checkpoints.files", { count: changes.files_changed })}`}
      </div>
      {shown.length === 0 ? null : (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {shown.map((file) => (
            <li key={file.path} className="flex min-w-0 justify-between gap-2">
              <span className="min-w-0 break-all">
                {file.previous_path === null
                  ? file.path
                  : t("session.checkpoints.renamed", {
                      from: file.previous_path,
                      to: file.path,
                    })}
              </span>
              <span className="flex-none whitespace-nowrap text-muted-foreground tabular-nums">
                {file.binary
                  ? t("session.checkpoints.binary")
                  : file.untracked
                    ? t("session.checkpoints.untracked")
                    : `+${file.additions ?? 0} −${file.deletions ?? 0}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {others > 0 ? (
        <span className="text-muted-foreground">
          {t("session.checkpoints.others", { count: others })}
        </span>
      ) : null}
    </div>
  );
}
