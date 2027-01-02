import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  Button,
  EmptyState,
  formatTableDateTime,
  KeyValueList,
  LINK_TOUCH_CLASS,
  Section,
  Skeleton,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";
import { assistantQuery } from "../api/assistant.ts";
import { agentsQuery } from "../api/queries.ts";
import { HiddenAgentTile } from "../components/agent-avatar.tsx";
import { EndedFold } from "../components/ended-fold.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  WaitDetails,
  type Watch,
  waitWhen,
} from "../components/watched-wait.tsx";
import {
  type allWatchesQuery,
  askerText,
  canTurnOn,
  comesDue,
  followUpSince,
  lineOf,
  useAskerNames,
  useTurnOff,
  useWatchPages,
  WatchPages,
  type WatchScope,
  WatchThread,
  watchState,
  watchTitle,
} from "../components/watches.tsx";
import { useI18n } from "../i18n/i18n.tsx";

type AllWatches = Awaited<
  ReturnType<NonNullable<ReturnType<typeof allWatchesQuery>["queryFn"]>>
>;

/**
 * What agents watch for the reader, across their sessions: what is open, then
 * what ended, folded. The server lists only what they asked for and may see.
 */
export function MyWatches({
  open,
  scope,
}: {
  /** What `open` was read for. */
  readonly scope: WatchScope;
  readonly open: UseQueryResult<AllWatches>;
}) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  const turnOff = useTurnOff(() => heading.current);
  const { data } = open;
  return (
    <Section
      className="min-w-0"
      title={t("agent.followUps.title")}
      titleProps={{ ref: heading, tabIndex: -1, className: "outline-none" }}
      badge={
        data ? (
          <Text as="span" variant="meta" className="tabular-nums">
            {data.open_count}
          </Text>
        ) : undefined
      }
      description={t("mySessions.watching.hint")}
    >
      <div className="flex min-w-0 flex-col gap-4">
        {turnOff.notice}
        {data ? (
          data.items.length > 0 ? (
            <WatchItems
              rows={data.items}
              turnOff={(watch) => turnOff.button(watch, false)}
            />
          ) : (
            <NothingWatched />
          )
        ) : open.error ? (
          <LoadFailure error={open.error} onRetry={() => void open.refetch()} />
        ) : (
          <Skeleton lines={2} label={t("agent.followUps.loading")} />
        )}
        {data && data.ended_count > 0 ? (
          <EndedFold count={data.ended_count}>
            <EndedItems
              scope={scope}
              turnOff={(watch) => turnOff.button(watch, false)}
            />
          </EndedFold>
        ) : null}
      </div>
      {turnOff.dialog}
    </Section>
  );
}

function NothingWatched() {
  const { t } = useI18n();
  return (
    <EmptyState
      framed
      size="sm"
      title={t("agent.followUps.emptyOpen")}
      description={t("agent.followUps.emptyOpenHint")}
    />
  );
}

function EndedItems({
  scope,
  turnOff,
}: {
  readonly scope: WatchScope;
  readonly turnOff: (watch: Watch) => ReactNode;
}) {
  const { t } = useI18n();
  return (
    <WatchPages
      pages={useWatchPages(scope, "ended", true)}
      loading={<Skeleton lines={2} label={t("agent.followUps.loading")} />}
      empty={<NothingWatched />}
    >
      {(rows) => <WatchItems rows={rows} turnOff={turnOff} ended />}
    </WatchPages>
  );
}

/**
 * One under another, a line between; an open one, or one to turn on again, has
 * its button and details.
 */
function WatchItems({
  rows,
  turnOff,
  ended = false,
}: {
  readonly rows: readonly Watch[];
  readonly turnOff: (watch: Watch) => ReactNode;
  readonly ended?: boolean;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const names = useAskerNames(rows);
  const agents = useQuery(agentsQuery(client)).data?.items;
  // No list of agents holds the reader's assistant.
  const assistant = useQuery(assistantQuery(client)).data?.assistant;
  return (
    <ul className="m-0 flex list-none flex-col border-t p-0">
      {rows.map((watch) => {
        const line = lineOf(watch);
        const { dot, label } = watchState(t, watch);
        const agentId =
          watch.type === "wait" ? watch.wait.agent_id : watch.agent_id;
        const agent =
          agents?.find((one) => one.id === agentId)?.name ??
          (assistant?.id === agentId ? assistant.name : undefined);
        const asker = askerText(t, names, watch);
        const meta: { readonly key: string; readonly node: ReactNode }[] = [
          {
            key: "when",
            node: (
              <span>
                {watch.type === "wait" ? (
                  waitWhen(t, locale, watch.wait)
                ) : comesDue(watch.follow_up) ? (
                  <>
                    {t("agent.followUps.nextReminder")}{" "}
                    <b className="font-medium whitespace-nowrap text-foreground">
                      {formatTableDateTime(watch.follow_up.due_at, locale)}
                    </b>
                  </>
                ) : (
                  followUpSince(t, locale, watch.follow_up).join(" · ")
                )}
              </span>
            ),
          },
          ...(agents
            ? [
                {
                  key: "agent",
                  node: (
                    <span className="inline-flex items-center gap-2">
                      {agent ? (
                        <AgentFace agent={{ id: agentId, name: agent }} />
                      ) : (
                        <HiddenAgentTile />
                      )}
                      {agent ?? t("session.agent.hidden")}
                    </span>
                  ),
                },
              ]
            : []),
          ...(ended
            ? []
            : [
                {
                  key: "asker",
                  node: (
                    <span>{t("agent.followUps.askedBy", { name: asker })}</span>
                  ),
                },
              ]),
          ...(line.slack_thread
            ? [{ key: "thread", node: <WatchThread watch={watch} /> }]
            : []),
        ];
        return (
          <li
            key={line.id}
            data-state={line.state}
            className="@container min-w-0 border-b py-4"
          >
            <p
              className={
                ended
                  ? "m-0 text-control wrap-anywhere"
                  : "m-0 font-medium text-control wrap-anywhere"
              }
            >
              {watchTitle(t, watch)}
            </p>
            <Text
              as="div"
              variant="meta"
              className="mt-1 flex flex-wrap items-center gap-x-1"
            >
              <StatusText status={dot} className="whitespace-normal">
                {label}
              </StatusText>
              {meta.map(({ key, node }) => (
                <Fragment key={key}>
                  <span aria-hidden="true">·</span>
                  {node}
                </Fragment>
              ))}
            </Text>
            {!ended || canTurnOn(watch) ? (
              <WatchActions watch={watch} asker={asker}>
                {turnOff(watch)}
              </WatchActions>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function WatchActions({
  watch,
  asker,
  children,
}: {
  readonly watch: Watch;
  readonly asker: string;
  readonly children: ReactNode;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  const line = lineOf(watch);
  const title = watchTitle(t, watch);
  const sessionId =
    watch.type === "wait" ? watch.wait.session_id : watch.session_id;
  const thread = line.slack_thread
    ? [
        {
          label: t("waits.detail.thread"),
          value: <WatchThread watch={watch} />,
        },
      ]
    : [];
  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 max-lg:mt-4 max-lg:gap-y-4">
        {children}
        <Button
          type="button"
          variant="link"
          className="h-auto gap-1 px-0 py-0 text-foreground"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={`${t("agent.followUps.details")}: ${title}`}
          onClick={() => setOpen((was) => !was)}
        >
          <ChevronRight
            aria-hidden="true"
            data-open={open}
            className="size-4 text-muted-foreground transition-transform data-[open=true]:rotate-90 motion-reduce:transition-none"
          />
          {t("agent.followUps.details")}
        </Button>
        {sessionId ? (
          <Link
            to="/sessions/$id"
            params={{ id: sessionId }}
            aria-label={`${t("agent.followUps.openSession")}: ${title}`}
            className={`${LINK_TOUCH_CLASS} inline-flex items-center gap-1 text-control text-link no-underline hover:underline`}
          >
            {t("agent.followUps.openSession")}
            <ChevronRight
              aria-hidden="true"
              className="size-4"
              strokeWidth={1.5}
            />
          </Link>
        ) : null}
      </div>
      {open ? (
        <div id={id} className="mt-3 min-w-0 rounded-card border p-4">
          {watch.type === "wait" ? (
            <WaitDetails
              wait={watch.wait}
              narrowOnly={[
                { label: t("waits.detail.asker"), value: asker },
                ...thread,
              ]}
            />
          ) : (
            <KeyValueList
              variant="grid"
              className="grid-cols-[--spacing(28)_minmax(0,1fr)]"
              items={[
                {
                  label: t("waits.detail.setAt"),
                  value: <TableTime value={line.created_at} locale={locale} />,
                },
                { label: t("waits.detail.asker"), value: asker },
                ...thread,
              ]}
            />
          )}
        </div>
      ) : null}
    </>
  );
}
