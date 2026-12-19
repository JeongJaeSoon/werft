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
  useMediaQuery,
} from "@werft-ai/ui";
import { Fragment, type ReactNode, useId, useState } from "react";
import { useSessionCheckpoints } from "../sessions.ts";
import { type BlockText, useBlockText } from "./text.ts";

/** Changed files a detail card names; the rest are counted. */
const CARD_FILES = 5;

// The 1px line sits 4px in, through the 9px dot's centre; it leaves a gap
// around each dot so a hollow one stays hollow.
const LINE =
  "before:absolute after:absolute before:left-[4px] after:left-[4px] before:w-px after:w-px before:bg-border after:bg-border before:content-[''] after:content-['']";
const NODE_ABOVE = `${LINE} before:top-0 before:h-[11px]`;
const NODE_BELOW = `${LINE} after:top-[26px] after:bottom-0`;
const JOIN_LINE =
  "before:absolute before:top-0 before:bottom-0 before:left-[4px] before:border-l before:border-dashed before:border-border-strong before:content-['']";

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
      className="flex min-w-0 flex-col"
    >
      {held}
      <h2 id={titleId} className="m-0 mt-4 mb-2 font-medium text-control">
        {t("session.checkpoints.title")}
      </h2>
      <Text variant="meta" className="m-0 mb-2 leading-4">
        {t("session.checkpoints.hint")}
      </Text>
      {noRepository ? (
        <Text
          variant="meta"
          className="m-0 mb-1 rounded-control bg-surface-sunken px-3 py-2 text-control"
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
            const newer = items[index - 1];
            const seamBelow =
              older !== undefined && older.attempt_id !== item.attempt_id;
            const seamAbove =
              newer !== undefined && newer.attempt_id !== item.attempt_id;
            // The grey line runs between the dots and stops at a join.
            const lines = [
              index === 0 || seamAbove ? "" : NODE_ABOVE,
              older === undefined || seamBelow ? "" : NODE_BELOW,
            ].join(" ");
            return (
              <Fragment key={item.revision}>
                <li
                  data-slot="checkpoint"
                  data-current={item.current ? "" : undefined}
                  className={`relative flex min-w-0 flex-col ${lines}`}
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
                </li>
                {seamBelow ? (
                  <li
                    data-slot="checkpoint-join"
                    className={`relative m-0 list-none py-[5px] pr-0 pb-[3px] pl-[21px] text-caption leading-4 text-subtle-foreground ${
                      item.parent_revision === null ? "" : JOIN_LINE
                    }`}
                  >
                    {item.parent_revision === null
                      ? t("session.checkpoints.fresh")
                      : t("session.checkpoints.resumed", {
                          revision: item.parent_revision,
                        })}
                  </li>
                ) : null}
              </Fragment>
            );
          })}
        </ol>
      )}
      {query.hasNextPage ? (
        <div className="mt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t("session.checkpoints.more")}
          </Button>
        </div>
      ) : null}
      {query.error && items.length > 0 ? (
        <div className="mt-2">
          {renderError(query.error, () => void query.refetch())}
        </div>
      ) : null}
    </section>
  );
}

/** "턴 2 · 파일 3개 +9 −1": counts that are zero are left out. */
function Counts({
  additions,
  deletions,
  retired,
}: {
  readonly additions: number;
  readonly deletions: number;
  readonly retired: boolean;
}) {
  const tone = (value: string) =>
    retired ? "" : `font-medium text-[var(--werft-tone-${value}-fg)]`;
  return (
    <>
      {additions > 0 || deletions === 0 ? (
        <span className={`tabular-nums ${tone("success")}`}>+{additions}</span>
      ) : null}
      {additions > 0 && deletions > 0 ? " " : null}
      {deletions > 0 ? (
        <span className={`tabular-nums ${tone("danger")}`}>−{deletions}</span>
      ) : null}
    </>
  );
}

function figures(
  t: BlockText,
  item: SessionCheckpoint,
  turn: number | undefined,
  repository: boolean,
): ReactNode[] {
  const parts: ReactNode[] = [];
  if (turn !== undefined) parts.push(t("session.checkpoints.turn", { turn }));
  const { changes } = item;
  if (changes === null) {
    if (repository) parts.push(t("session.checkpoints.uncounted"));
  } else if (changes.files_changed === 0) {
    parts.push(t("session.checkpoints.noChanges"));
  } else {
    parts.push(
      <>
        {t("session.checkpoints.files", { count: changes.files_changed })}
        {changes.additions > 0 || changes.deletions > 0 ? " " : null}
        <Counts
          additions={changes.additions}
          deletions={changes.deletions}
          retired={item.retired}
        />
      </>,
    );
  }
  return parts;
}

/** The parts joined by " · ", or null when there are none. */
function joined(parts: readonly ReactNode[]): ReactNode {
  if (parts.length === 0) return null;
  return parts.map((part, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed, ordered list
    <Fragment key={index}>
      {index === 0 ? null : " · "}
      {part}
    </Fragment>
  ));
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
  // Beside the row where the side panel is a column; under it on a sheet.
  const beside = useMediaQuery("(min-width: 64rem)", true);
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
  const second = joined([
    ...figures(t, item, turn, repository),
    ...(item.collected ? [t("session.checkpoints.collected")] : []),
  ]);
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
          className={`-ml-[6px] grid w-[calc(100%+6px)] min-w-0 cursor-pointer grid-cols-[9px_minmax(0,1fr)] gap-x-3 rounded-control border-0 bg-transparent py-2 pr-2 pl-[6px] text-left font-[inherit] text-control hover:bg-hover aria-expanded:bg-hover ${
            item.retired ? "text-subtle-foreground" : ""
          }`}
        >
          <Dot current={item.current} retired={item.retired} />
          <span className="flex h-5 min-w-0 items-center gap-2">
            <span
              className={`font-mono text-control tabular-nums ${
                item.current
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground"
              }`}
            >
              #{item.revision}
            </span>
            <TableTime
              value={item.committed_at}
              locale={locale}
              now={now}
              tabIndex={-1}
            />
            {status === null ? null : (
              <span className="ml-auto">
                {item.current ? (
                  <StatusText status="done">{status}</StatusText>
                ) : (
                  <StatusText status="idle">{status}</StatusText>
                )}
              </span>
            )}
          </span>
          {second === null ? null : (
            <span className="col-start-2 mt-0.5 text-caption leading-4 text-subtle-foreground">
              {second}
            </span>
          )}
        </button>
      </PopoverAnchor>
      <PopoverContent
        side={beside ? "left" : "bottom"}
        align="start"
        sideOffset={12}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="w-85 max-w-[calc(100vw-var(--werft-space-4))] py-[10px]"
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
      ? "border-[1.5px] border-subtle-foreground"
      : "bg-muted-foreground";
  return (
    <span
      data-slot="checkpoint-dot"
      aria-hidden="true"
      className={`row-span-2 mt-[6px] box-border size-[9px] rounded-full ${shape}`}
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
    <div
      data-slot="checkpoint-card"
      className={`flex flex-col ${item.retired ? "text-subtle-foreground" : ""}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={`font-mono ${
            item.retired ? "" : "font-semibold text-foreground"
          }`}
        >
          #{item.revision}
        </span>
        {item.current ? (
          <StatusText status="done">
            {t("session.checkpoints.current")}
          </StatusText>
        ) : item.retired ? (
          <StatusText status="idle">
            {t("session.checkpoints.retired")}
          </StatusText>
        ) : null}
      </div>
      <div className="mt-0.5 text-caption leading-4 text-subtle-foreground">
        <TableTime value={item.committed_at} locale={locale} tabIndex={-1} />
        {turn === undefined
          ? ""
          : ` · ${t("session.checkpoints.turn", { turn })}`}
        {changes === null ? (
          ""
        ) : (
          <>
            {` · ${t("session.checkpoints.files", { count: changes.files_changed })}`}
            {changes.additions > 0 || changes.deletions > 0 ? " " : null}
            <Counts
              additions={changes.additions}
              deletions={changes.deletions}
              retired={item.retired}
            />
          </>
        )}
      </div>
      {shown.length === 0 ? null : (
        <ul className="m-0 mt-2 grid list-none gap-1 border-t p-0 pt-2 text-caption leading-4">
          {shown.map((file) => (
            <li key={file.path} className="flex min-w-0 justify-between gap-3">
              <span className="min-w-0 break-words font-mono">
                {file.previous_path === null
                  ? file.path
                  : t("session.checkpoints.renamed", {
                      from: file.previous_path,
                      to: file.path,
                    })}
              </span>
              <span className="flex-none whitespace-nowrap text-muted-foreground tabular-nums">
                {file.binary ? (
                  t("session.checkpoints.binary")
                ) : file.untracked ? (
                  t("session.checkpoints.untracked")
                ) : (
                  <Counts
                    additions={file.additions ?? 0}
                    deletions={file.deletions ?? 0}
                    retired={item.retired}
                  />
                )}
              </span>
            </li>
          ))}
          {others > 0 ? (
            <li data-slot="checkpoint-more" className="text-muted-foreground">
              {t("session.checkpoints.others", { count: others })}
            </li>
          ) : null}
        </ul>
      )}
    </div>
  );
}
