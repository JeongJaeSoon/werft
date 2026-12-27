import { isApiError } from "@werft-ai/client";
import {
  EmptyState,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableNarrowOnly,
  GridTableRow,
  RowLines,
  Section,
  Skeleton,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";
import { EndedFold } from "../../components/ended-fold.tsx";
import {
  WaitDetails,
  WaitStatus,
  WaitTitle,
  WaitWhen,
  type Watch,
} from "../../components/watched-wait.tsx";
import {
  askerText,
  type FollowUp,
  followUpSince,
  followUpState,
  lineOf,
  useAskerNames,
  useTurnOff,
  useWatchPages,
  WatchPages,
  WatchThread,
  watchTitle,
} from "../../components/watches.tsx";
import { useI18n } from "../../i18n/i18n.tsx";

// Fixed: Slack's answer to a press of [Turn off] links here.
const ANCHOR = "watch";

/**
 * What the agent set for itself while working, open ones first: threads to
 * look at again and pull requests it waits on. The server lists only the
 * lines this reader may see.
 */
export function FollowUpsSection({
  agentId,
  manages,
  mounted,
}: {
  readonly agentId: string;
  /** Holds `routine.manage` on the agent, as the server judges a turn-off. */
  readonly manages: boolean;
  /** Read once the tab has been opened. */
  readonly mounted: boolean;
}) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  const turnOff = useTurnOff(() => heading.current);
  const pages = useWatchPages({ agent_id: agentId }, "open", mounted);
  const counts = pages.data?.pages[0];
  // The agent is gone or not this reader's: the turns below say so.
  if (
    isApiError(pages.error, "NOT_FOUND") ||
    isApiError(pages.error, "FORBIDDEN")
  ) {
    return null;
  }
  return (
    <Section
      id={ANCHOR}
      className="min-w-0"
      title={t("agent.followUps.title")}
      titleProps={{ ref: heading, tabIndex: -1, className: "outline-none" }}
      badge={
        counts ? (
          <Text as="span" variant="meta" className="tabular-nums">
            {counts.open_count}
          </Text>
        ) : undefined
      }
      description={t("agent.followUps.hint")}
    >
      <div className="flex min-w-0 flex-col gap-4">
        {turnOff.notice}
        <AgentWatchPages
          pages={pages}
          turnOff={(watch) => turnOff.button(watch, manages)}
        />
        {counts && counts.ended_count > 0 ? (
          <EndedFold count={counts.ended_count}>
            <EndedWatches agentId={agentId} />
          </EndedFold>
        ) : null}
      </div>
      {turnOff.dialog}
    </Section>
  );
}

function EndedWatches({ agentId }: { readonly agentId: string }) {
  return (
    <AgentWatchPages
      pages={useWatchPages({ agent_id: agentId }, "ended", true)}
    />
  );
}

function AgentWatchPages({
  pages,
  turnOff,
}: {
  readonly pages: ReturnType<typeof useWatchPages>;
  readonly turnOff?: TurnOff | undefined;
}) {
  const { t } = useI18n();
  return (
    <WatchPages
      pages={pages}
      loading={<Skeleton lines={2} label={t("agent.followUps.loading")} />}
      empty={
        <EmptyState
          framed
          size="sm"
          title={t("agent.followUps.emptyOpen")}
          description={t("agent.followUps.emptyOpenHint")}
        />
      }
    >
      {(rows) => <WatchTable rows={rows} turnOff={turnOff} />}
    </WatchPages>
  );
}

// What it watches | state | when | asked by | thread, and in the open list
// turn off. At 640px or less the first and last stay: state and when go under
// the first, who asked and the thread into the opened row or, for a line that
// does not open, there.
const COLUMNS =
  "minmax(0,2fr) minmax(0,1fr) minmax(0,1.2fr) minmax(0,0.8fr) max-content";

/** The open list's last column: a button, or nothing where it is refused. */
type TurnOff = (watch: Watch) => ReactNode;

function WatchTable({
  rows,
  turnOff,
}: {
  readonly rows: readonly Watch[];
  readonly turnOff?: TurnOff | undefined;
}) {
  const { t } = useI18n();
  const names = useAskerNames(rows);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const detailsId = useId();
  const toggle = (id: string) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <GridTable
      aria-label={t(turnOff ? "agent.followUps.title" : "waits.ended")}
      columns={turnOff ? `${COLUMNS} max-content` : COLUMNS}
      align={["start", "start", "start", "start", "start", "action"]}
      narrowAt={640}
      narrowColumns={turnOff ? "minmax(0,1fr) max-content" : "minmax(0,1fr)"}
      // No frame, so the rows start and end on the page's edges.
      className="[--werft-row-padding-x:--spacing(0)]"
    >
      <GridTableHeader>
        <GridTableColumnHeader>
          {t("agent.followUps.column.what")}
        </GridTableColumnHeader>
        <GridTableColumnHeader hideNarrow>
          {t("agent.followUps.column.state")}
        </GridTableColumnHeader>
        <GridTableColumnHeader hideNarrow>
          {t("agent.followUps.column.when")}
        </GridTableColumnHeader>
        <GridTableColumnHeader hideNarrow>
          {t("agent.followUps.column.asker")}
        </GridTableColumnHeader>
        <GridTableColumnHeader hideNarrow>
          {t("agent.followUps.column.thread")}
        </GridTableColumnHeader>
        {turnOff ? (
          <GridTableColumnHeader>
            {t("agent.followUps.column.actions")}
          </GridTableColumnHeader>
        ) : null}
      </GridTableHeader>
      {rows.map((watch) => {
        const { id, state, slack_thread } = lineOf(watch);
        const open = opened.has(id);
        const asker = askerText(t, names, watch);
        const thread = slack_thread ? <WatchThread watch={watch} /> : null;
        const isWait = watch.type === "wait";
        const status = isWait ? (
          <WaitStatus wait={watch.wait} />
        ) : (
          <FollowUpStatus followUp={watch.follow_up} />
        );
        const when = isWait ? (
          <WaitWhen wait={watch.wait} />
        ) : (
          <FollowUpWhen followUp={watch.follow_up} />
        );
        return (
          <Fragment key={id}>
            <GridTableRow
              data-state={state}
              className={open ? "border-b-0" : undefined}
            >
              <GridTableCell>
                <RowLines>
                  {isWait ? (
                    <WaitTitle
                      wait={watch.wait}
                      open={open}
                      detailsId={`${detailsId}-${id}`}
                      onToggle={() => toggle(id)}
                    />
                  ) : (
                    // Starts where a wait's title does, past its arrow.
                    <Text
                      as="span"
                      className="line-clamp-2 whitespace-normal ps-5 font-medium wrap-anywhere"
                      title={watch.follow_up.note ?? undefined}
                    >
                      {watchTitle(t, watch)}
                    </Text>
                  )}
                  <NarrowLine>
                    {status}
                    {when}
                  </NarrowLine>
                  {isWait ? null : (
                    <NarrowLine>
                      {asker}
                      {thread}
                    </NarrowLine>
                  )}
                </RowLines>
              </GridTableCell>
              <GridTableCell hideNarrow>{status}</GridTableCell>
              <GridTableCell hideNarrow>{when}</GridTableCell>
              <GridTableCell hideNarrow>
                <Text as="span" className="min-w-0 truncate">
                  {asker}
                </Text>
              </GridTableCell>
              <GridTableCell hideNarrow>{thread}</GridTableCell>
              {turnOff ? <GridTableCell>{turnOff(watch)}</GridTableCell> : null}
            </GridTableRow>
            {isWait && open ? (
              <GridTableRow id={`${detailsId}-${id}`}>
                <GridTableCell
                  className="col-span-full"
                  aria-colspan={turnOff ? 6 : 5}
                >
                  <WaitDetails
                    wait={watch.wait}
                    narrowOnly={[
                      { label: t("waits.detail.asker"), value: asker },
                      ...(thread
                        ? [{ label: t("waits.detail.thread"), value: thread }]
                        : []),
                    ]}
                  />
                </GridTableCell>
              </GridTableRow>
            ) : null}
          </Fragment>
        );
      })}
    </GridTable>
  );
}

function NarrowLine({ children }: { readonly children: ReactNode }) {
  return (
    <GridTableNarrowOnly className="flex-wrap gap-x-2 gap-y-0.5 ps-5 text-caption text-subtle-foreground max-md:last:pb-2">
      {children}
    </GridTableNarrowOnly>
  );
}

function FollowUpStatus({ followUp }: { readonly followUp: FollowUp }) {
  const { t } = useI18n();
  const { dot, label } = followUpState(t, followUp);
  return (
    <StatusText status={dot} className="whitespace-normal">
      {label}
    </StatusText>
  );
}

/** Its next reminder; for a held or an ended one, since when and why. */
function FollowUpWhen({ followUp }: { readonly followUp: FollowUp }) {
  const { t, locale } = useI18n();
  if (followUp.state === "pending") {
    return (
      <span className="flex flex-wrap gap-x-1">
        {t("agent.followUps.nextReminder")}
        <TableTime value={followUp.due_at} locale={locale} />
      </span>
    );
  }
  return (
    <span className="min-w-0">
      {followUpSince(t, locale, followUp).join(" · ")}
    </span>
  );
}
