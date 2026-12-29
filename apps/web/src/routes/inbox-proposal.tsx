import { Link } from "@tanstack/react-router";
import type { components } from "@werft-ai/client";
import { Markdown } from "@werft-ai/react/components";
import {
  Link as ExternalLink,
  KeyValueList,
  TableTime,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { goalPastTitle } from "../components/inbox-proposals.ts";
import { ProposalAnswers } from "../components/proposal-answers.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { repositoryReadLine } from "./agent-detail/conversation-turn-detail.tsx";

export type InboxProposal =
  components["schemas"]["ListTaskProposalsResponse"]["items"][number];

/** One proposal in the inbox's panel: what it would do, why, and what to do with it. */
export function ProposalInboxDetail({
  proposal,
  onPressed,
  onSkipped,
}: {
  readonly proposal: InboxProposal;
  /**
   * Start was answered, with the session it opened if there is one to go to;
   * without it the row stays shown once it leaves the list.
   */
  readonly onPressed: (sessionId: string | undefined) => void;
  readonly onSkipped: () => void;
}) {
  const { t, locale } = useI18n();
  const places = proposal.repository_reads ?? [];
  const run = proposal.routine?.run_id ? proposal.routine : null;
  const why: { label: string; value: ReactNode }[] = [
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
    {
      label: t("agent.proposals.goal"),
      value: (
        <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">
          {goalPastTitle(proposal)}
        </span>
      ),
    },
    ...(proposal.done_when
      ? [{ label: t("agent.proposals.doneWhen"), value: proposal.done_when }]
      : []),
    {
      label: t("inbox.proposal.expires"),
      value: <TableTime value={proposal.expires_at} locale={locale} />,
    },
  ];
  return (
    <div data-window-part className="flex min-w-0 flex-col gap-3">
      {proposal.words ? (
        <Markdown text={proposal.words} className="wrap-anywhere" />
      ) : null}
      <ProposalAnswers
        agentId={proposal.agent_id}
        proposalId={proposal.id}
        teamId={proposal.slack_thread?.team_id}
        open
        skippable
        onPressed={(said) => onPressed(said?.session_id)}
        onSkipped={onSkipped}
      />
      <section
        aria-label={t("inbox.proposal.why")}
        className="mt-1 flex min-w-0 flex-col gap-2 border-t pt-4"
      >
        <h3 className="m-0 font-medium text-caption text-subtle-foreground">
          {t("inbox.proposal.why")}
        </h3>
        <KeyValueList variant="grid" items={why} />
        <Text variant="sub">{t("agent.proposals.startNote")}</Text>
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
