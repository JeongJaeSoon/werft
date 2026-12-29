import { randomUUID } from "node:crypto";
import {
  LOOK_AROUND_IMPORTANCE_VALUES,
  type LookAroundImportance,
  type LookAroundItem,
  type LookAroundTargetKey,
  type LookAroundTargetState,
  type LookAroundWithdrawnReason,
  PROPOSAL_BODY_MAX,
  PROPOSAL_TITLE_MAX,
  proposalSaysTooMuch,
  TASK_INTERPRETATION_TEXT_MAX,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  wrongInputError,
} from "@werft-ai/contracts/agent-error";
import { z } from "zod";
import type { ConversationTaskDraft } from "../../../conversations/index.ts";
import {
  LOOK_AROUND_CHANGE_UNREAD,
  type LookAroundChangeReader,
  type LookAroundProposalSkip,
  type LookAroundTargetChange,
  type LookAroundTargetReader,
  type LookAroundTargetScope,
  lookAroundTargetKey,
  lookAroundTargetVerdict,
} from "../../../routines/index.ts";
import {
  errorResult,
  type WerftMcpCall,
  type WerftMcpPart,
  werftTool,
} from "../part.ts";

export const WERFT_PROPOSE_TASK_TOOL = "propose_task";

export type LookAroundProposalInput = {
  proposalId: TaskProposalId;
  sourceId: string;
  item: LookAroundItem;
  /**
   * How the item changed. An issue's or pull request's as the server read it;
   * any other item's as the model read it from its place.
   */
  change: LookAroundTargetChange;
  draft: ConversationTaskDraft;
  /** Where its run's list puts it among the run's proposals. */
  importance: LookAroundImportance;
  /** Its issue or pull request as the server read it; null when it did not. */
  targetState: LookAroundTargetState | null;
};

/** An open proposal of the routine's, due a look at its target. */
export type LookAroundTargetDue = {
  proposalId: TaskProposalId;
  target: LookAroundTargetKey;
  proposedState: LookAroundTargetState | null;
};

export type LookAroundProposalOutcome =
  | { outcome: "opened"; expiresAt: Date }
  | { outcome: "skipped"; reason: LookAroundProposalSkip }
  | {
      outcome: "refused";
      reason:
        | "not_look_around"
        | "unknown_source"
        | "item_not_of_source"
        | "item_gone";
    };

/**
 * What a call is judged and written by. The session, its agent, workspace
 * and run are the call's grant's alone; nothing in the arguments names them.
 */
export interface LookAroundProposalStore {
  /**
   * Whether a look-around run opened the call's session. The engine asks for
   * its tools as it starts, before the run's turn runs, so what it is shown
   * is the session's; what it may write is the turn's (`lookAroundRun`).
   */
  openedByLookAround(call: WerftMcpCall): Promise<boolean>;
  /**
   * The routine and places of the look-around run whose turn the attempt is
   * running, from the grant; null for any other turn.
   */
  lookAroundRun(
    call: WerftMcpCall,
  ): Promise<(LookAroundTargetScope & { routineId: string }) | null>;
  /** Judged again from the grant, in the transaction that writes the row. */
  propose(
    call: WerftMcpCall,
    input: LookAroundProposalInput,
  ): Promise<LookAroundProposalOutcome>;
  /**
   * Up to `limit` of the routine's open proposals but `except`, the longest
   * unlooked-at first, each marked looked at now.
   */
  targetsDue(
    routine: { workspaceId: string; routineId: string },
    input: { limit: number; except: TaskProposalId },
  ): Promise<LookAroundTargetDue[]>;
  /** Withdraws it if it is still open and still the routine's; whether it did. */
  withdrawForTarget(
    routine: { workspaceId: string; routineId: string },
    input: { proposalId: TaskProposalId; reason: LookAroundWithdrawnReason },
  ): Promise<boolean>;
}

/** How many other proposals' targets one call looks at. */
export const LOOK_AROUND_TARGETS_PER_CALL = 3;

const text = z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX);
const name = z.string().min(1).max(200);
const OFFER_TOO_LONG = `it is all the channel is shown, one or two sentences on one line of at most ${PROPOSAL_BODY_MAX} characters. The rest goes in \`goal\``;

const input = z.strictObject({
  source_id: z
    .string()
    .min(1)
    .max(128)
    .describe("The id of one of this routine's places, as its run lists it."),
  item: z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.enum(["issue", "pull_request"]),
        number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      }),
      z.strictObject({ kind: z.literal("workflow"), name }),
      z.strictObject({ kind: z.literal("task"), task_id: name }),
      z.strictObject({ kind: z.literal("connector_item"), id: name }),
      z.strictObject({
        kind: z.literal("message"),
        ts: z
          .string()
          .regex(/^\d{1,12}\.\d{6}$/)
          .describe("A channel's post, by the ts the run lists it with."),
      }),
    ])
    .describe("The one thing in that place the proposal is about."),
  changed_at: z.iso
    .datetime({ offset: true })
    .describe("When the item last changed, as its place reports it."),
  offer: z
    .string()
    .trim()
    .min(1)
    .max(PROPOSAL_BODY_MAX, { error: OFFER_TOO_LONG, abort: true })
    .refine((offer) => !proposalSaysTooMuch(offer), OFFER_TOO_LONG)
    .describe(
      `What the channel reads on the card: what you suggest and why, in one or two sentences on one line, at most ${PROPOSAL_BODY_MAX} characters, in the channel's language, said politely to a person who may start it (in Korean, 합니다체). Leave out instructions, how it ends, what it will not do and where it answers.`,
    ),
  changes: z
    .boolean()
    .describe(
      "Whether the task would change files, GitHub or another service; false when it only reads and answers. The card says which.",
    ),
  goal: text.describe(
    `The task's instructions, which the card does not show. Its first line names the task in at most ${PROPOSAL_TITLE_MAX} characters, in the channel's language, as the name of a piece of work and not a sentence: a list of proposals shows it alone. The rest says what to do and what not to do.`,
  ),
  done_when: text.describe(
    "How a person would know it is done. The task gets it; the card does not show it.",
  ),
  repository: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe("owner/name to work in; leave out for the agent's own."),
  importance: z
    .enum(LOOK_AROUND_IMPORTANCE_VALUES)
    .default("medium")
    .describe(
      "How much the task matters beside this run's other proposals; the run's list shows high first.",
    ),
});

const itemOf = (item: z.infer<typeof input>["item"]): LookAroundItem => {
  switch (item.kind) {
    case "issue":
    case "pull_request":
      return { kind: item.kind, number: item.number };
    case "workflow":
      return { kind: "workflow", name: item.name };
    case "task":
      return { kind: "task", taskId: item.task_id };
    case "connector_item":
      return { kind: "connector_item", id: item.id };
    case "message":
      return { kind: "message", ts: item.ts };
  }
};

const SKIPPED: Record<LookAroundProposalSkip, string> = {
  open_proposal:
    "Not proposed: a proposal about this item is still open. Do not propose it again in this run.",
  open_work:
    "Not proposed: work about this item is already running. Do not propose it again in this run.",
  expired_without_change:
    "Not proposed: an earlier proposal about this item expired and the item has not changed since; what this workspace's agents did to it does not count. Propose it again only after it changes.",
  started_without_change:
    "Not proposed: a person already started a task about this item and the item has not changed since; what this workspace's agents did to it does not count. Propose it again only after it changes.",
  change_unread:
    "Not proposed: this item was proposed before, and Werft could not read whether it changed since. Do not propose it again in this run; the next run looks again.",
};

const wrong = (field: string, message: string) =>
  wrongInputError([{ path: [field], message }]);
const REFUSED: Record<
  Extract<LookAroundProposalOutcome, { outcome: "refused" }>["reason"],
  AgentError
> = {
  not_look_around: agentError("LOOK_AROUND_ONLY"),
  unknown_source: wrong(
    "source_id",
    "it is not one of this routine's places, whose ids the run lists",
  ),
  item_not_of_source: wrong(
    "item",
    "that kind of item is not found in that kind of place",
  ),
  item_gone: agentError("NOT_FOUND", {
    next: "stop",
    fill: { what: "post of that `ts`, which was deleted since," },
  }),
};

const DESCRIPTION = [
  "Proposes one task about one item found in a place this look-around routine watches. A person starts it, or it expires; nothing runs until then.",
  "It writes only the proposal in Werft and nothing outside it. Call it once per item worth a task, with the place's id, the item, when the item last changed, what you offer the channel, what the task would do, and how much it matters beside the run's others.",
  "The answer says whether it was proposed, or why not: a proposal or work about the item is already open, or an earlier one expired or was started with no change since.",
].join(" ");

/**
 * The look-around run's one tool that writes: a proposal row in Werft,
 * judged again on every call from the call's grant.
 */
export function lookAroundPart(deps: {
  store: LookAroundProposalStore;
  readTarget: LookAroundTargetReader;
  readChange: LookAroundChangeReader;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
}): WerftMcpPart {
  // The routine's other open proposals whose targets went away since: read
  // outside the write, and whatever comes of it, the call's answer stands.
  const withdrawStale = async (
    run: LookAroundTargetScope & { routineId: string },
    except: TaskProposalId,
  ) => {
    const routine = { workspaceId: run.workspaceId, routineId: run.routineId };
    const due = await deps.store.targetsDue(routine, {
      limit: LOOK_AROUND_TARGETS_PER_CALL,
      except,
    });
    for (const proposal of due) {
      const verdict = lookAroundTargetVerdict(
        proposal.proposedState,
        await deps.readTarget(run, proposal.target),
      );
      if (verdict.kind !== "withdraw") continue;
      await deps.store.withdrawForTarget(routine, {
        proposalId: proposal.proposalId,
        reason: verdict.reason,
      });
    }
  };
  return {
    tools: [
      {
        ...werftTool({
          name: WERFT_PROPOSE_TASK_TOOL,
          description: DESCRIPTION,
          input,
          async call(args, call) {
            const proposalId = randomUUID() as TaskProposalId;
            const item = itemOf(args.item);
            const run = await deps.store.lookAroundRun(call);
            const target = lookAroundTargetKey(args.source_id, item);
            const readChange = () => {
              switch (item.kind) {
                case "issue":
                case "pull_request":
                  return run === null
                    ? LOOK_AROUND_CHANGE_UNREAD
                    : deps.readChange(run, target);
                // A post is as old as its ts, whatever the model says of it.
                case "message":
                  return { at: Number(item.ts) * 1000, undated: "" };
                default:
                  return { at: Date.parse(args.changed_at), undated: "" };
              }
            };
            const [now, change] = await Promise.all([
              run && deps.readTarget(run, target),
              readChange(),
            ]);
            const outcome = await deps.store.propose(call, {
              proposalId,
              sourceId: args.source_id,
              item,
              change,
              draft: {
                goal: args.goal,
                doneWhen: args.done_when,
                repository: args.repository ?? null,
                offer: args.offer,
                changes: args.changes,
              },
              importance: args.importance,
              targetState: now === "open" || now === "closed" ? now : null,
            });
            if (run !== null) {
              await withdrawStale(run, proposalId).catch((error: unknown) =>
                deps.logger.warn("Look-around targets not looked at", {
                  routine_id: run.routineId,
                  error: error instanceof Error ? error.name : "unknown",
                }),
              );
            }
            switch (outcome.outcome) {
              case "opened":
                return {
                  content: [
                    {
                      type: "text",
                      text: `Proposed. It stays open for a person to start until ${outcome.expiresAt.toISOString()}.`,
                    },
                  ],
                };
              case "skipped":
                return {
                  content: [{ type: "text", text: SKIPPED[outcome.reason] }],
                };
              case "refused":
                return errorResult(REFUSED[outcome.reason]);
            }
          },
        }),
        writes: true,
        availableTo: (call) => deps.store.openedByLookAround(call),
      },
    ],
  };
}
