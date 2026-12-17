import { useInfiniteQuery } from "@tanstack/react-query";
import { type components, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Markdown } from "@werft-ai/react/components";
import {
  Button,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  EmptyState,
  Heading,
  KeyValueList,
  Link,
  Section,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import {
  ProposalStart,
  proposalsKey,
  repositoryReadLine,
} from "./conversation-turn-detail.tsx";

type OpenProposal =
  components["schemas"]["ListTaskProposalsResponse"]["items"][number];

/**
 * The agent's proposals still open, to read and start from the console as
 * from their Slack thread. A row picked stays in the panel once it starts
 * and leaves the list, so what the press came to stays shown.
 */
export function ProposalsTab({
  agentId,
  mounted,
}: {
  readonly agentId: string;
  readonly mounted: boolean;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const pages = useInfiniteQuery({
    queryKey: proposalsKey(client, agentId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/task-proposals", {
          params: {
            query: {
              agent_id: agentId,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    enabled: mounted,
    retry: false,
  });
  const [picked, setPicked] = useState<OpenProposal | null>(null);
  const [sheet, setSheet] = useState(false);
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  const pick = (item: OpenProposal) => {
    setPicked(item);
    setSheet(true);
  };

  let list: ReactNode;
  if (pages.isPending) {
    list = <Skeleton lines={3} label={t("agent.proposals.loading")} />;
  } else if (pages.error && items.length === 0) {
    list = (
      <LoadFailure error={pages.error} onRetry={() => void pages.refetch()} />
    );
  } else if (items.length === 0) {
    list = (
      <EmptyState
        framed
        size="sm"
        title={t("agent.proposals.empty")}
        description={t("agent.proposals.emptyHint")}
      />
    );
  } else {
    list = (
      <div className="flex min-w-0 flex-col gap-3">
        <TableContainer label={t("agent.proposals.title")}>
          <Table stackOnPhone={true}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" variant="text">
                  {t("agent.proposals.column.proposal")}
                </TableHead>
                <TableHead scope="col" variant="nowrap">
                  {t("agent.proposals.column.openedAt")}
                </TableHead>
                <TableHead scope="col" variant="nowrap">
                  {t("agent.proposals.column.expiresAt")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow
                  key={item.id}
                  data-state={item.id === picked?.id ? "selected" : undefined}
                >
                  <TableCell
                    variant="text"
                    summary={
                      <>
                        {t("agent.proposals.column.expiresAt")}{" "}
                        <TableTime value={item.expires_at} locale={locale} />
                      </>
                    }
                  >
                    <button
                      type="button"
                      aria-current={item.id === picked?.id || undefined}
                      className={
                        item.withheld
                          ? "block w-full truncate text-left text-subtle-foreground hover:underline"
                          : "block w-full truncate text-left hover:underline"
                      }
                      onClick={() => pick(item)}
                    >
                      {item.withheld
                        ? t("agent.proposals.withheld")
                        : item.title}
                    </button>
                  </TableCell>
                  <TableCell variant="nowrap">
                    <TableTime value={item.opened_at} locale={locale} />
                  </TableCell>
                  <TableCell variant="nowrap">
                    <TableTime value={item.expires_at} locale={locale} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {pages.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            aria-disabled={pages.isFetchingNextPage || undefined}
            onClick={() => {
              if (!pages.isFetchingNextPage) void pages.fetchNextPage();
            }}
          >
            {t("agent.proposals.more")}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <Section
      title={t("agent.proposals.title")}
      description={t("agent.proposals.hint")}
    >
      <DetailPanelRoot open={sheet} onOpenChange={setSheet}>
        <DetailLayout>
          {list}
          {items.length === 0 && picked === null ? null : (
            <DetailPanel
              label={t("agent.proposals.panel")}
              closeLabel={t("agent.proposals.close")}
            >
              {picked === null ? (
                <Text variant="sub">{t("agent.proposals.pickHint")}</Text>
              ) : (
                <ProposalDetail
                  key={picked.id}
                  agentId={agentId}
                  proposal={picked}
                  open={items.some((item) => item.id === picked.id)}
                />
              )}
            </DetailPanel>
          )}
        </DetailLayout>
      </DetailPanelRoot>
    </Section>
  );
}

function ProposalDetail({
  agentId,
  proposal,
  open,
}: {
  readonly agentId: string;
  readonly proposal: OpenProposal;
  /** Still on the list: open and not past its time. */
  readonly open: boolean;
}) {
  const { t, locale } = useI18n();
  const times = [
    {
      label: t("agent.proposals.column.openedAt"),
      value: <TableTime value={proposal.opened_at} locale={locale} />,
    },
    {
      label: t("agent.proposals.column.expiresAt"),
      value: <TableTime value={proposal.expires_at} locale={locale} />,
    },
  ];
  if (proposal.withheld) {
    return (
      <div className="flex min-w-0 flex-col gap-3">
        <Heading level={3} size="section" className="wrap-anywhere">
          {t("agent.proposals.withheld")}
        </Heading>
        <Text variant="sub">{t("agent.proposals.withheldHint")}</Text>
        <KeyValueList items={times} />
      </div>
    );
  }
  const places = proposal.repository_reads ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Heading level={3} size="section" className="wrap-anywhere">
        {proposal.title}
      </Heading>
      <KeyValueList
        items={[
          {
            label: t("agent.proposals.goal"),
            value: (
              <span className="wrap-anywhere whitespace-pre-wrap">
                {proposal.goal}
              </span>
            ),
          },
          {
            label: t("agent.proposals.doneWhen"),
            value: (
              <span className="wrap-anywhere whitespace-pre-wrap">
                {proposal.done_when || t("agent.proposals.noDoneWhen")}
              </span>
            ),
          },
          {
            label: t("agent.conversations.detail.reason"),
            value: (
              <span className="wrap-anywhere whitespace-pre-wrap">
                {proposal.reason ?? t("agent.conversations.detail.noReason")}
              </span>
            ),
          },
          ...times,
        ]}
      />
      {proposal.words ? (
        <div className="flex min-w-0 flex-col gap-1">
          <Text variant="meta">
            {t("agent.conversations.detail.proposalText")}
          </Text>
          <Markdown text={proposal.words} className="wrap-anywhere" />
        </div>
      ) : null}
      <div className="flex min-w-0 flex-col gap-1">
        <Text variant="meta">
          {t("agent.conversations.detail.repositoryReads")}
        </Text>
        {places.length === 0 ? (
          <Text variant="sub">
            {t("agent.conversations.detail.noRepositoryReads")}
          </Text>
        ) : (
          <ul className="m-0 flex min-w-0 list-none flex-col gap-1 p-0">
            {places.map((place) => (
              <li
                key={`${place.kind} ${place.repository} ${place.path} ${place.number} ${place.commit}`}
                className="wrap-anywhere"
              >
                <Text variant="sub">{repositoryReadLine(t, place)}</Text>
              </li>
            ))}
          </ul>
        )}
      </div>
      {proposal.slack_thread ? (
        <Link
          href={proposal.slack_thread.url}
          target="_blank"
          rel="noreferrer"
          variant="table"
          className="self-start"
        >
          {t("agent.conversations.slackThread")}
        </Link>
      ) : null}
      <div className="flex min-w-0 flex-col gap-2">
        {open ? (
          <Text variant="sub">{t("agent.proposals.startNote")}</Text>
        ) : null}
        <ProposalStart agentId={agentId} proposalId={proposal.id} open={open} />
      </div>
    </div>
  );
}
