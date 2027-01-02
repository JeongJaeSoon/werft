import type {
  SlackNoticeMessage,
  TaskProposalStartResult,
} from "@werft-ai/contracts";
import type { RoutineProposalStartResult } from "@werft-ai/platform";

/**
 * Judges the presser as the task's requester and starts it, or says why not.
 * The press is only read here; the judgment and the start are behind it.
 */
export type TaskProposalStarter<Result = TaskProposalStartResult> = {
  start(input: ProposalPress): Promise<Result>;
};

/** A press on a proposal's card, by whom and on which. */
export type ProposalPress = {
  agentId: string;
  workspaceId: string;
  /** The agent's Slack app as Werft keeps it, and its id at Slack. */
  slackAppId: string;
  appId: string;
  teamId: string;
  slackUserId: string;
  channelId: string;
  threadTs: string;
  messageTs: string;
  proposalId: string;
};

// What the presser alone is told when [Start] started nothing. A refused
// presser was told why by the starter, as a refused task request is.
export const PROPOSAL_NOTICES: Record<
  TaskProposalStartResult,
  SlackNoticeMessage | null
> = {
  started: null,
  expired: "proposalExpired",
  already_started: "proposalAlreadyStarted",
  refused: null,
  unavailable: "proposalUnavailable",
};

// Told to the presser alone; a routine turned on shows on its card.
export const ROUTINE_PROPOSAL_NOTICES: Record<
  RoutineProposalStartResult,
  SlackNoticeMessage | null
> = {
  started: null,
  started_unposted: "routineProposalStartedUnposted",
  started_home: "routineProposalStartedHome",
  expired: "proposalExpired",
  already_started: "routineProposalAlreadyStarted",
  refused: "routineProposalNoRight",
  sharing_unconfirmed: "routineProposalSharingUnconfirmed",
  shared: "routineProposalShared",
  over: "proposalOver",
  unavailable: "proposalUnavailable",
};
