import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type components, isApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Markdown } from "@werft-ai/react/components";
import {
  Button,
  Link as ExternalLink,
  KeyValueList,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { inboxProposalsKey } from "../components/inbox-proposals.ts";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import {
  ProposalStart,
  repositoryReadLine,
} from "./agent-detail/conversation-turn-detail.tsx";

export type InboxProposal =
  components["schemas"]["ListTaskProposalsResponse"]["items"][number];

/** One proposal in the inbox's panel: what it would do, why, and what to do with it. */
export function ProposalInboxDetail({
  proposal,
  onPressed,
  onSkipped,
}: {
  readonly proposal: InboxProposal;
  /** Start was answered: the row stays shown once it leaves the list. */
  readonly onPressed: () => void;
  readonly onSkipped: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [skipping, setSkipping] = useState(false);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  // Start came to something a second press would not change.
  const [ended, setEnded] = useState(false);
  const skip = async () => {
    setSkipping(true);
    setFailed(null);
    try {
      await unwrap(
        client.POST("/v1/task-proposals/{proposal_id}/skip", {
          params: { path: { proposal_id: proposal.id } },
        }),
      );
    } catch (error) {
      setFailed(isApiError(error) ? errorKey(error.code) : "error.UNKNOWN");
      setSkipping(false);
      return;
    }
    onSkipped();
    await queryClient.invalidateQueries({
      queryKey: inboxProposalsKey(client),
    });
  };
  const places = proposal.repository_reads ?? [];
  const run = proposal.routine?.run_id ? proposal.routine : null;
  const why: { label: string; value: ReactNode }[] = proposal.withheld
    ? []
    : [
        {
          label: t("inbox.proposal.reason"),
          value: proposal.reason ?? t("agent.conversations.detail.noReason"),
        },
        {
          label: t("inbox.proposal.seen"),
          value:
            places.length === 0 && !proposal.slack_thread ? (
              t("agent.conversations.detail.noRepositoryReads")
            ) : (
              <span className="flex min-w-0 flex-col items-start gap-1">
                {places.map((place) => (
                  <span
                    key={`${place.kind} ${place.repository} ${place.path} ${place.number} ${place.commit}`}
                  >
                    {repositoryReadLine(t, place)}
                  </span>
                ))}
                {proposal.slack_thread ? (
                  <ExternalLink
                    href={proposal.slack_thread.url}
                    target="_blank"
                    rel="noreferrer"
                    variant="table"
                  >
                    {t("agent.conversations.slackThread")}
                  </ExternalLink>
                ) : null}
              </span>
            ),
        },
        { label: t("agent.proposals.goal"), value: proposal.goal },
        ...(proposal.done_when
          ? [
              {
                label: t("agent.proposals.doneWhen"),
                value: proposal.done_when,
              },
            ]
          : []),
      ];
  why.push({
    label: t("inbox.proposal.expires"),
    value: <TableTime value={proposal.expires_at} locale={locale} />,
  });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {proposal.withheld ? (
        <Text variant="sub">{t("agent.proposals.withheldHint")}</Text>
      ) : proposal.words ? (
        <Markdown text={proposal.words} className="wrap-anywhere" />
      ) : null}
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        {proposal.withheld ? null : (
          <ProposalStart
            agentId={proposal.agent_id}
            proposalId={proposal.id}
            open={!ended}
            onPressed={(said) => {
              // A person who has to link their account presses again after.
              if (said !== null && said.reason !== "unlinked") setEnded(true);
              onPressed();
            }}
          />
        )}
        {ended ? null : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={skipping}
            // The next proposal's [Skip] takes this one's place.
            once={true}
            onClick={() => void skip()}
          >
            {t("inbox.proposal.skip")}
          </Button>
        )}
      </div>
      {failed ? (
        <Text variant="sub" role="alert">
          {t(failed)}
        </Text>
      ) : null}
      <section
        aria-label={t("inbox.proposal.why")}
        className="mt-1 flex min-w-0 flex-col gap-2 border-t pt-4"
      >
        <h3 className="m-0 font-medium text-caption text-subtle-foreground">
          {t("inbox.proposal.why")}
        </h3>
        <KeyValueList variant="grid" items={why} />
        {proposal.withheld ? null : (
          <Text variant="sub">{t("agent.proposals.startNote")}</Text>
        )}
        {run ? (
          <Link
            to="/agents/$id/routines/$routineId"
            params={{ id: proposal.agent_id, routineId: run.id }}
            className="self-start text-caption underline"
          >
            {t("inbox.proposal.runs")}
          </Link>
        ) : null}
      </section>
    </div>
  );
}
