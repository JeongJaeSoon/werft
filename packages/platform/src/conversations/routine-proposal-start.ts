import type { TaskProposalStartResult } from "@werft-ai/contracts";
import type { CheckedForWorkspace } from "@werft-ai/system";
import type { Principal } from "../access-control/index.ts";
import {
  hiddenWords,
  keptOffChannel,
  nextRunAt,
  readRoutineSchedule,
} from "../routines/index.ts";
import type { ChannelSharingNow } from "../surface/index.ts";
import type { ChannelGuestsReadable } from "../surface/ports/channel-kind-readable.ts";
import type {
  RoutineProposalStartStore,
  StartableRoutineProposal,
} from "./ports/conversation-proposal-store.ts";

/**
 * What a press on a routine draft's [Start] came to: as a task proposal's,
 * a look-around whose channel Slack would not say who shares, or one turned
 * on that posts nothing in its channel, or posts in the agent's home channel
 * (`postsAt`).
 */
export type RoutineProposalStartResult =
  | TaskProposalStartResult
  | "started_unposted"
  | "started_home"
  | "sharing_unconfirmed";

/** Where its runs post: as its draft says, nowhere, or the agent's home channel. */
export type RoutineProposalPostsAt = "drafted" | "nowhere" | "home";

/** What a press of [View] on a routine draft's card may be shown. */
export type RoutineProposalView =
  | {
      status: "open";
      card: NonNullable<StartableRoutineProposal["card"]>;
      /** As of now. */
      postsAt: RoutineProposalPostsAt;
    }
  | {
      /** `unlinked`: a member's, who has yet to link their Slack account. */
      status:
        | "refused"
        | "unlinked"
        | "expired"
        | "already_started"
        | "unavailable";
    };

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
 * channel's binding: `dropped` when the press reached no agent of the app,
 * `unlinked` for a member refused for want of a live Slack link alone.
 * An allowed presser with no linked account has no `userId`.
 */
export type RoutineProposalPresserJudgment =
  | { status: "dropped" }
  | { status: "refused" | "unlinked" }
  | {
      status: "allowed";
      principal: Principal;
      userId: string | null;
      /** Of the workspace as a guest, or not known to be a member. */
      guest: boolean;
    };

type JudgeDeps = {
  store: Pick<RoutineProposalStartStore, "startable">;
  judgePresser(
    press: RoutineProposalPress,
  ): Promise<RoutineProposalPresserJudgment>;
  guestsIn: ChannelGuestsReadable["guestsIn"];
  sharingOf: ChannelSharingNow;
  logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
};

/**
 * What a look-around no guest is to know of finds goes up in the agent's home
 * channel, whoever is in its own.
 */
const postsAt = async (
  deps: JudgeDeps,
  proposal: StartableRoutineProposal,
): Promise<RoutineProposalPostsAt> =>
  proposal.closedToGuests && proposal.draft.sources !== undefined
    ? "home"
    : (await keptOffChannel(deps, proposal.closedToGuests, proposal))
      ? "nowhere"
      : "drafted";

const STARTED = {
  drafted: "started",
  nowhere: "started_unposted",
  home: "started_home",
} as const satisfies Record<RoutineProposalPostsAt, RoutineProposalStartResult>;

type JudgedPress =
  | { not: "expired" | "unavailable" | "refused" | "unlinked"; reason: string }
  | {
      not: null;
      proposal: StartableRoutineProposal;
      principal: Principal;
      userId: string;
    };

/** The draft a press names, for one who may start work in its channel. */
async function judgedPress(
  deps: JudgeDeps,
  press: RoutineProposalPress,
): Promise<JudgedPress> {
  const proposal = await deps.store.startable(
    press.workspaceId,
    press.proposalId,
  );
  // Its row is gone: pressing again does not bring it back.
  if (proposal === null) return { not: "expired", reason: "gone" };
  if (proposal.agentId.toLowerCase() !== press.agentId.toLowerCase()) {
    return { not: "unavailable", reason: "unknown_proposal" };
  }
  // A press from a message outside the card's own thread turns nothing on.
  if (
    proposal.channelId !== press.channelId ||
    proposal.cardThreadTs !== press.threadTs
  ) {
    return { not: "unavailable", reason: "other_thread" };
  }
  const judged = await deps.judgePresser(press);
  if (judged.status === "dropped") {
    return { not: "unavailable", reason: "dropped" };
  }
  if (judged.status !== "allowed") {
    return { not: judged.status, reason: judged.status };
  }
  const { userId, principal } = judged;
  if (userId === null) return { not: "refused", reason: "unlinked" };
  if (proposal.closedToGuests && judged.guest) {
    return { not: "refused", reason: "guest" };
  }
  return { not: null, proposal, principal, userId };
}

/** The draft itself, for a member who asks to read it before it is started. */
export async function viewRoutineProposal(
  deps: JudgeDeps,
  press: RoutineProposalPress,
): Promise<RoutineProposalView> {
  const judged = await judgedPress(deps, press);
  if (judged.not !== null) {
    deps.logger.info("Routine proposal not shown", {
      proposal_id: press.proposalId,
      agent_id: press.agentId,
      reason: judged.reason,
    });
    return { status: judged.not };
  }
  const { proposal } = judged;
  if (proposal.state === "started") return { status: "already_started" };
  if (proposal.state === "expired") return { status: "expired" };
  if (proposal.card === null) return { status: "unavailable" };
  return {
    status: "open",
    card: proposal.card,
    postsAt: await postsAt(deps, proposal),
  };
}

/**
 * A press of a routine draft's [Start]: anyone who may start work in the
 * channel turns the routine on, as its maker, once, whoever else presses
 * with them. Nothing runs now: its first run is its next one. A press past
 * the proposal's time turns nothing on and closes it.
 */
export async function startRoutineProposal(
  deps: JudgeDeps & {
    store: RoutineProposalStartStore;
    /** Redraws its card as started, with no [Start] left on it. */
    messages: {
      closeStarted(proposal: {
        turnId: string;
        agentId: string;
      }): Promise<void>;
    };
    /** What the workspace's masking rules hid on the card. */
    checked?: CheckedForWorkspace;
    now?: () => number;
  },
  press: RoutineProposalPress,
): Promise<RoutineProposalStartResult> {
  const ids = { proposal_id: press.proposalId, agent_id: press.agentId };
  const not = (
    result: Exclude<
      RoutineProposalStartResult,
      (typeof STARTED)[keyof typeof STARTED]
    >,
    reason: string,
  ) => {
    deps.logger.info("Routine proposal not started", { ...ids, reason });
    return result;
  };
  const judged = await judgedPress(deps, press);
  if (judged.not !== null) {
    return not(
      judged.not === "unlinked" ? "refused" : judged.not,
      judged.reason,
    );
  }
  const { proposal } = judged;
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
  const place = await postsAt(deps, proposal);
  const hides = async (text: string) =>
    (await hiddenWords(deps.checked).offered(press.workspaceId, text, null))
      .hides;
  const started = await deps.store.start({
    workspaceId: press.workspaceId,
    proposalId: proposal.id,
    createdByUserId: judged.userId,
    teamChangedAt: proposal.teamChangedAt,
    schedule: read.schedule,
    timeZone: read.timeZone,
    nextRunAt: first,
    nameHiddenFromWriter: await hides(proposal.draft.name),
    hiddenFromWriter: await hides(proposal.draft.instructions),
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
  return STARTED[place];
}
