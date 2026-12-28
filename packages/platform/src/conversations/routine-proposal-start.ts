import type { TaskProposalStartResult } from "@werft-ai/contracts";
import type { Principal } from "../access-control/index.ts";
import { nextRunAt, readRoutineSchedule } from "../routines/index.ts";
import type { ChannelSharingNow } from "../surface/index.ts";
import type { RoutineProposalStartStore } from "./ports/conversation-proposal-store.ts";

/**
 * What a press on a routine draft's [Start] came to: as a task proposal's,
 * a look-around whose channel Slack would not say who shares, or an agent
 * with no managing team yet, whose holding team's members start none.
 */
export type RoutineProposalStartResult =
  | TaskProposalStartResult
  | "unassigned"
  | "sharing_unconfirmed";

/** A press of a routine draft's [Start], as Slack sent it. */
export type RoutineProposalPress = {
  proposalId: string;
  agentId: string;
  workspaceId: string;
  channelId: string;
  threadTs: string;
};

/**
 * The presser judged as a message of theirs in the channel is, against the
 * channel's binding: `dropped` when the press reached no agent of the app.
 * An allowed presser with no linked account has no `userId`.
 */
export type RoutineProposalPresserJudgment =
  | { status: "dropped" }
  | { status: "refused" | "unassigned" }
  | { status: "allowed"; principal: Principal; userId: string | null };

/**
 * A press of a routine draft's [Start]: anyone who may start work in the
 * channel turns the routine on, as its maker, once, whoever else presses
 * with them. Nothing runs now: its first run is its next one. A press past
 * the proposal's time turns nothing on and closes it.
 */
export async function startRoutineProposal(
  deps: {
    store: RoutineProposalStartStore;
    judgePresser(
      press: RoutineProposalPress,
    ): Promise<RoutineProposalPresserJudgment>;
    /** Asked for a look-around's draft alone. */
    sharingOf: ChannelSharingNow;
    /** Redraws its card as started, with no [Start] left on it. */
    messages: {
      closeStarted(proposal: {
        turnId: string;
        agentId: string;
      }): Promise<void>;
    };
    now?: () => number;
    logger: {
      info(message: string, fields?: Record<string, unknown>): void;
      warn(message: string, fields?: Record<string, unknown>): void;
    };
  },
  press: RoutineProposalPress,
): Promise<RoutineProposalStartResult> {
  const ids = { proposal_id: press.proposalId, agent_id: press.agentId };
  const not = (
    result: Exclude<RoutineProposalStartResult, "started">,
    reason: string,
  ) => {
    deps.logger.info("Routine proposal not started", { ...ids, reason });
    return result;
  };
  const proposal = await deps.store.startable(
    press.workspaceId,
    press.proposalId,
  );
  // Its row is gone: pressing again does not bring it back.
  if (proposal === null) return not("expired", "gone");
  if (proposal.agentId.toLowerCase() !== press.agentId.toLowerCase()) {
    return not("unavailable", "unknown_proposal");
  }
  // A press from a message outside the card's own thread turns nothing on.
  if (
    proposal.channelId !== press.channelId ||
    proposal.cardThreadTs !== press.threadTs
  ) {
    return not("unavailable", "other_thread");
  }
  const judged = await deps.judgePresser(press);
  if (judged.status === "dropped") return not("unavailable", "dropped");
  if (judged.status !== "allowed") return not(judged.status, judged.status);
  if (judged.userId === null) return not("refused", "unlinked");
  if (proposal.draft.sources !== undefined) {
    const sharing = await deps.sharingOf(proposal, "listen");
    if (sharing === null) return not("sharing_unconfirmed", "unconfirmed");
    // Shared since the draft was made: no look-around is set up there.
    if (sharing === "external") return not("unavailable", "shared_channel");
  }
  const read = readRoutineSchedule(
    proposal.draft.schedule,
    proposal.draft.timeZone,
  );
  const first =
    "problem" in read
      ? null
      : nextRunAt(read.schedule, read.timeZone, (deps.now ?? Date.now)());
  if ("problem" in read || first === null) {
    return not("expired", "no_run_left");
  }
  const started = await deps.store.start({
    workspaceId: press.workspaceId,
    proposalId: proposal.id,
    createdByUserId: judged.userId,
    teamChangedAt: proposal.teamChangedAt,
    schedule: read.schedule,
    timeZone: read.timeZone,
    nextRunAt: first,
    audit: { principal: judged.principal, receiptId: crypto.randomUUID() },
  });
  // The card keeps its [Start]: pressed again, the presser is judged again.
  if (started === "team_changed") return not("unavailable", started);
  if (started !== "started") return not(started, started);
  deps.logger.info("Routine proposal started", ids);
  await deps.messages
    .closeStarted({ turnId: proposal.turnId, agentId: proposal.agentId })
    .catch((error: unknown) => {
      deps.logger.warn("Started routine proposal's card not closed", {
        ...ids,
        error,
      });
    });
  return "started";
}
