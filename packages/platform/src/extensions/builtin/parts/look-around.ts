import { randomUUID } from "node:crypto";
import {
  LOOK_AROUND_IMPORTANCE_VALUES,
  type LookAroundImportance,
  type LookAroundItem,
  TASK_INTERPRETATION_TEXT_MAX,
  type TaskProposalId,
} from "@werft-ai/contracts";
import { z } from "zod";
import type { ConversationTaskDraft } from "../../../conversations/conversation-tasks.ts";
import type { LookAroundProposalSkip } from "../../../routines/look-around-targets.ts";
import { type WerftMcpCall, type WerftMcpPart, werftTool } from "../part.ts";

export const WERFT_PROPOSE_TASK_TOOL = "propose_task";

export type LookAroundProposalInput = {
  proposalId: TaskProposalId;
  sourceId: string;
  item: LookAroundItem;
  /** When the item last changed, as the model read it from its place. */
  changedAt: number;
  draft: ConversationTaskDraft;
  /** Where its run's list puts it among the run's proposals. */
  importance: LookAroundImportance;
};

export type LookAroundProposalOutcome =
  | { outcome: "opened"; expiresAt: Date }
  | { outcome: "skipped"; reason: LookAroundProposalSkip }
  | {
      outcome: "refused";
      reason: "not_look_around" | "unknown_source" | "item_not_of_source";
    };

/**
 * What a call is judged and written by. The session, its agent, workspace
 * and run are the call's grant's alone; nothing in the arguments names them.
 */
export interface LookAroundProposalStore {
  /** Whether the attempt is running a turn of a look-around routine's run. */
  inLookAroundRun(call: WerftMcpCall): Promise<boolean>;
  /** Judged again from the grant, in the transaction that writes the row. */
  propose(
    call: WerftMcpCall,
    input: LookAroundProposalInput,
  ): Promise<LookAroundProposalOutcome>;
}

const text = z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX);
const name = z.string().min(1).max(200);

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
    ])
    .describe("The one thing in that place the proposal is about."),
  changed_at: z.iso
    .datetime({ offset: true })
    .describe("When the item last changed, as its place reports it."),
  goal: text.describe("What the task would do, in one or two sentences."),
  done_when: text.describe("How a person would know it is done."),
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
  }
};

const SKIPPED: Record<LookAroundProposalSkip, string> = {
  open_proposal:
    "Not proposed: a proposal about this item is still open. Do not propose it again in this run.",
  open_work:
    "Not proposed: work about this item is already running. Do not propose it again in this run.",
  expired_without_change:
    "Not proposed: an earlier proposal about this item expired and the item has not changed since. Propose it again only after it changes.",
};

const REFUSED: Record<
  Extract<LookAroundProposalOutcome, { outcome: "refused" }>["reason"],
  string
> = {
  not_look_around:
    "Refused: only a look-around routine's run may propose a task here.",
  unknown_source:
    "Refused: source_id is not one of this routine's places. Use an id the run lists.",
  item_not_of_source:
    "Refused: that kind of item is not found in that kind of place.",
};

const DESCRIPTION = [
  "Proposes one task about one item found in a place this look-around routine watches. A person starts it, or it expires; nothing runs until then.",
  "It writes only the proposal in Werft and nothing outside it. Call it once per item worth a task, with the place's id, the item, when the item last changed, what the task would do, and how much it matters beside the run's others.",
  "The answer says whether it was proposed, or why not: a proposal or work about the item is already open, or an earlier one expired with no change since.",
].join(" ");

/**
 * The look-around run's one tool that writes: a proposal row in Werft,
 * judged again on every call from the call's grant.
 */
export function lookAroundPart(deps: {
  store: LookAroundProposalStore;
}): WerftMcpPart {
  return {
    tools: [
      {
        ...werftTool({
          name: WERFT_PROPOSE_TASK_TOOL,
          description: DESCRIPTION,
          input,
          async call(args, call) {
            const outcome = await deps.store.propose(call, {
              proposalId: randomUUID() as TaskProposalId,
              sourceId: args.source_id,
              item: itemOf(args.item),
              changedAt: Date.parse(args.changed_at),
              draft: {
                goal: args.goal,
                doneWhen: args.done_when,
                repository: args.repository ?? null,
              },
              importance: args.importance,
            });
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
                return {
                  isError: true,
                  content: [{ type: "text", text: REFUSED[outcome.reason] }],
                };
            }
          },
        }),
        writes: true,
        availableTo: (call) => deps.store.inLookAroundRun(call),
      },
    ],
  };
}
