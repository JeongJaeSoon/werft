import type {
  SessionCheckpoint,
  SessionDetail as SessionDetailData,
  TurnSummary,
} from "@werft-ai/contracts";
import {
  Button,
  DETAIL_PANEL_BESIDE,
  Popover,
  PopoverAnchor,
  PopoverContent,
  StatusText,
  TableTime,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { sessionRepositoriesOf } from "../components/session/session-repositories.tsx";
import { useSessionCheckpoints } from "../sessions.ts";
import { type BlockText, useBlockText } from "./text.ts";

/** Changed files a detail card names; the rest are counted. */
const CARD_FILES = 5;

/** How long the pointer may be between a row and its card before the card closes. */
const CROSSING_MS = 150;

// The 1px line sits 4px in, through the 9px dot's centre; it leaves a gap
// around each dot so a hollow one stays hollow.
const LINE =
  "before:absolute after:absolute before:left-1 after:left-1 before:w-px after:w-px before:bg-border after:bg-border before:content-[''] after:content-['']";
const NODE_ABOVE = `${LINE} before:top-0 before:h-2.75`;
const NODE_BELOW = `${LINE} after:top-6.5 after:bottom-0`;
const JOIN_LINE =
  "before:absolute before:top-0 before:bottom-0 before:left-1 before:border-l before:border-dashed before:border-border-strong before:content-['']";

interface TimelineProps {
  readonly session: SessionDetailData;
  readonly turns: readonly TurnSummary[] | undefined;
  readonly renderError: (error: unknown, retry: () => void) => ReactNode;
  readonly now: number;
}

interface OpenCard {
  readonly revision: number;
  /** Kept open by a click or a tap, not only by the pointer or focus being there. */
  readonly pinned: boolean;
}

/** `:focus-visible` is what tells a keyboard's focus from a click's; a DOM without it counts as keyboard. */
function focusVisible(element: Element): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}

/**
 * Which row's card is open: one at a time, the last one asked for. A card
 * the pointer shows closes when it leaves; one a click pinned stays until
 * another click, a click outside, or Esc.
 */
function useCheckpointCards() {
  const [card, setCard] = useState<OpenCard | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    card,
    show(revision: number, pin: boolean) {
      clearTimeout(timer.current);
      setCard((current) =>
        current?.revision === revision
          ? { revision, pinned: current.pinned || pin }
          : { revision, pinned: pin },
      );
    },
    hide() {
      clearTimeout(timer.current);
      setCard(null);
    },
    /** Focus left the row: its card goes unless it was pinned. */
    blur(revision: number) {
      setCard((current) =>
        current?.revision === revision && !current.pinned ? null : current,
      );
    },
    /** The pointer left a row or its card: a short wait lets it cross to the other. */
    leave(keep: () => boolean) {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        if (keep()) return;
        setCard((current) => (current?.pinned ? current : null));
      }, CROSSING_MS);
    },
    stay() {
      clearTimeout(timer.current);
    },
  };
}

type Cards = ReturnType<typeof useCheckpointCards>;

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
  const cards = useCheckpointCards();
  const query = useSessionCheckpoints(session.id, true);
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  // The turn list counts from 1, as the steps do.
  const numbers = new Map(
    (turns ?? []).map((turn, index) => [turn.turn_id, index + 1]),
  );
  const repository = sessionRepositoriesOf(session).length > 0;
  // A session with no repository reports no counts on any line it has.
  const noRepository =
    !repository &&
    items.length > 0 &&
    items.every((item) => item.changes === null);
  // No heading over nothing: it comes with the first checkpoint.
  if (items.length === 0 && !query.error) return <>{held}</>;
  return (
    <section
      aria-labelledby={titleId}
      data-slot="session-checkpoints"
      className="flex min-w-0 flex-col"
    >
      {held}
      <h2
        id={titleId}
        className="m-0 mt-6 mb-1 font-medium text-control leading-5"
      >
        {t("session.checkpoints.title")}
      </h2>
      <Text variant="meta" className="m-0 mb-3 text-muted-foreground leading-5">
        {t("session.checkpoints.hint")}
      </Text>
      {noRepository ? (
        <Text
          variant="body"
          className="m-0 mb-1 rounded-control bg-secondary px-3 py-2"
        >
          {t("session.checkpoints.noRepo")}
        </Text>
      ) : null}
      {query.error && items.length === 0 ? (
        renderError(query.error, () => void query.refetch())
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
                    repository={repository}
                    now={now}
                    cards={cards}
                  />
                </li>
                {seamBelow ? (
                  <li
                    data-slot="checkpoint-join"
                    className={`relative m-0 list-none pt-1.25 pr-0 pb-0.75 pl-5 text-caption leading-4 text-subtle-foreground ${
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

/** "+9 −1", "+9" or "−1"; a side that is zero is left out unless both are. */
function Counts({
  additions,
  deletions,
  retired,
}: {
  readonly additions: number;
  readonly deletions: number;
  readonly retired: boolean;
}) {
  return (
    <>
      {additions > 0 || deletions === 0 ? (
        <span
          className={`tabular-nums ${retired ? "" : "font-medium text-[var(--werft-tone-success-fg)]"}`}
        >
          +{additions}
        </span>
      ) : null}
      {additions > 0 && deletions > 0 ? " " : null}
      {deletions > 0 ? (
        <span
          className={`tabular-nums ${retired ? "" : "font-medium text-[var(--werft-tone-danger-fg)]"}`}
        >
          −{deletions}
        </span>
      ) : null}
    </>
  );
}

/** "턴 2", "파일 3개 +9 −1": what a line and its card say, leaving out a count that is zero. */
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
        {changes.additions > 0 || changes.deletions > 0 ? (
          <>
            {" "}
            <Counts
              additions={changes.additions}
              deletions={changes.deletions}
              retired={item.retired}
            />
          </>
        ) : null}
      </>,
    );
  }
  if (item.collected) parts.push(t("session.checkpoints.collected"));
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
  cards,
}: {
  readonly item: SessionCheckpoint;
  readonly turn: number | undefined;
  readonly repository: boolean;
  readonly now: number;
  readonly cards: Cards;
}) {
  const { t, locale } = useBlockText();
  const cardId = useId();
  const button = useRef<HTMLButtonElement>(null);
  // Beside the row where the side panel is a column; under it on a sheet.
  const beside = useMediaQuery(DETAIL_PANEL_BESIDE, true);
  const { revision } = item;
  const open = cards.card?.revision === revision;
  const pinned = open && cards.card?.pinned === true;
  const keyboardHere = () =>
    button.current !== null &&
    button.current.ownerDocument.activeElement === button.current &&
    focusVisible(button.current);
  const status = item.current
    ? t("session.checkpoints.current")
    : item.retired
      ? t("session.checkpoints.retired")
      : null;
  const second = joined(figures(t, item, turn, repository));
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) cards.hide();
      }}
    >
      <PopoverAnchor asChild={true}>
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={cardId}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") cards.show(revision, false);
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") cards.leave(keyboardHere);
          }}
          onFocus={(event) => {
            if (focusVisible(event.currentTarget)) cards.show(revision, false);
          }}
          onBlur={() => cards.blur(revision)}
          onClick={() => {
            if (pinned) cards.hide();
            else cards.show(revision, true);
          }}
          className={`-ml-2 grid w-[calc(100%+var(--werft-space-2))] min-w-0 cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-control border-0 bg-transparent px-2 py-2 text-left font-[inherit] text-control hover:bg-hover aria-expanded:bg-hover ${
            item.retired ? "text-subtle-foreground" : ""
          }`}
        >
          <Dot current={item.current} retired={item.retired} />
          <span className="flex h-5 min-w-0 items-center gap-2 leading-5">
            <span
              className={`font-mono text-control tabular-nums ${
                item.current
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground"
              }`}
            >
              #{revision}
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
        id={cardId}
        aria-labelledby={`${cardId}-title`}
        side={beside ? "left" : "bottom"}
        align="start"
        sideOffset={beside ? 12 : 4}
        collisionPadding={8}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        // Focus and the row's own press are the row's to handle; Radix would
        // read the row, which is outside the card, as a reason to close it.
        onFocusOutside={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => {
          if (button.current?.contains(event.target as Node))
            event.preventDefault();
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") cards.stay();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") cards.leave(keyboardHere);
        }}
        // A pinned card covers the rows under it on a phone, so a tap on it
        // closes it too, unless text in it is being selected.
        onClick={(event) => {
          if (
            pinned &&
            !event.currentTarget.ownerDocument.getSelection()?.toString()
          )
            cards.hide();
        }}
        className="w-85 max-w-[calc(100vw-var(--werft-space-4))] border-0 px-3 py-2.5 text-control leading-5"
      >
        <CheckpointCard
          item={item}
          turn={turn}
          repository={repository}
          now={now}
          titleId={`${cardId}-title`}
        />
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
      ? "border-[length:calc(var(--werft-space-1-5)/4)] border-subtle-foreground"
      : "bg-muted-foreground";
  return (
    // 9px, so that the 1px line runs through its middle.
    <span aria-hidden="true" className="relative row-span-2 w-3">
      <span
        data-slot="checkpoint-dot"
        className={`absolute top-1.5 left-0 box-border size-2.25 rounded-full ${shape}`}
      />
    </span>
  );
}

function CheckpointCard({
  item,
  turn,
  repository,
  now,
  titleId,
}: {
  readonly item: SessionCheckpoint;
  readonly turn: number | undefined;
  readonly repository: boolean;
  readonly now: number;
  readonly titleId: string;
}) {
  const { t, locale } = useBlockText();
  const { changes } = item;
  const files = changes?.files ?? [];
  const shown = files.slice(0, CARD_FILES);
  const withheld = changes?.withheld?.files ?? 0;
  const others = (changes?.files_changed ?? 0) - shown.length - withheld;
  const status = item.current
    ? t("session.checkpoints.current")
    : item.retired
      ? t("session.checkpoints.retired")
      : null;
  return (
    <div
      data-slot="checkpoint-card"
      className={`flex flex-col ${item.retired ? "text-subtle-foreground" : ""}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          id={titleId}
          className={`font-mono ${
            item.retired ? "" : "font-semibold text-foreground"
          }`}
        >
          #{item.revision}
        </span>
        {status === null ? null : (
          <span className="ml-auto">
            {item.current ? (
              <StatusText status="done">{status}</StatusText>
            ) : (
              <StatusText status="idle">{status}</StatusText>
            )}
          </span>
        )}
      </div>
      <div className="mt-0.5 text-caption leading-4 text-subtle-foreground">
        {joined([
          <TableTime
            key="time"
            value={item.committed_at}
            locale={locale}
            now={now}
            tabIndex={-1}
          />,
          ...figures(t, item, turn, repository),
        ])}
      </div>
      {shown.length + withheld === 0 ? null : (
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
          {withheld > 0 ? (
            <li
              data-slot="checkpoint-withheld"
              className="text-muted-foreground"
            >
              {t(
                changes?.withheld?.reason === "source_emptied"
                  ? "session.checkpoints.sourceEmptied"
                  : "session.checkpoints.withheld",
                { count: withheld },
              )}
            </li>
          ) : null}
        </ul>
      )}
    </div>
  );
}
