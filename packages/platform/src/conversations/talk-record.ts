import {
  type ConversationHandoffTool,
  type ConversationHandoffToolResponse,
  type ConversationRuntimeId,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  TALK_RECORD_TOOL,
} from "@werft-ai/contracts";
import { z } from "zod";
import { toolInputSchema } from "../extensions/index.ts";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
import { fittedReadResult } from "./conversation-read-tools.ts";
import type { ConversationReadToolStore } from "./ports/conversation-read-tool-store.ts";
import type { TalkMessage } from "./ports/talk-fold-store.ts";
import type { TalkRecordStore } from "./ports/talk-record-store.ts";
import type { ThreadPostTexts } from "./ports/thread-post-texts.ts";
import { TURN_READ_TOO_MUCH } from "./source-sets.ts";
import { talkMessageSources, withTalkPosts } from "./talk-memory.ts";
import { tellsMoreThan } from "./talk-told.ts";

/** How many messages one call shows, and goes through to find its words. */
const SHOWN = 20;
const SEARCHED_PAGE = 60;
const SEARCHED_PAGES = 4;
/** What of a message, and of its answer, is shown: two always fit a result. */
const TEXT_CHARS = 1_000;

const input = z.strictObject({
  words: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Only messages that hold one of these words, or whose answer does, separated by spaces. Give the shortest form of each.",
    ),
  until: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Only what was said up to this time, as 2026-01-31T09:00:00Z."),
  older_than: z
    .uuid()
    .optional()
    .describe("The `older_than` of the read this one goes on from."),
});

/** The tool whole, as a DM's turn carries it to its engine. */
export const talkRecordToolDefinition = (): ConversationHandoffTool => ({
  name: TALK_RECORD_TOOL,
  description:
    "Reads what you and this person said to each other before, in this one-to-one conversation and its threads, the newest first. Use it when the person means something said earlier that you were not given: your notes tell about when it was. Say that you do not find it rather than guess. When there is more, the answer gives `older_than`: call again with it to read on.",
  input_schema: toolInputSchema(input),
});

type Outcome =
  | ConversationHandoffToolResponse
  | { outcome: "unknown_turn" | "not_holder" | "lease_expired" };

const folded = (text: string) => text.normalize("NFC").toLowerCase();
const cut = (text: string) => Array.from(text).slice(0, TEXT_CHARS).join("");

/** A DM's own record, as its turns read it: that person's DM and no other. */
export function createTalkRecordTool(deps: {
  turns: Pick<
    ConversationReadToolStore,
    | "admit"
    | "addDirectSources"
    | "markInternalRead"
    | "markNotesRead"
    | "readTooMuch"
  >;
  record: TalkRecordStore;
  postTexts: ThreadPostTexts | undefined;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  return {
    async call(
      request: {
        runtimeId: ConversationRuntimeId;
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
        args: Record<string, unknown>;
      } & ConversationRuntimeTokenCaller,
    ): Promise<Outcome> {
      const { args, ...lease } = request;
      const admitted = await deps.turns.admit({
        ...lease,
        tool: TALK_RECORD_TOOL,
        now: now(),
      });
      switch (admitted.outcome) {
        case "tool_call_limit":
        case "thread_read_limit":
          return { outcome: "refused", reason: "tool_call_limit" };
        case "admitted":
          break;
        default:
          return admitted;
      }
      const { turn } = admitted;
      if (turn.place.kind !== "dm") {
        return { outcome: "refused", reason: "tool_not_allowed" };
      }
      const parsed = input.safeParse(args);
      if (!parsed.success) {
        const fields = parsed.error.issues.map((issue) => issue.path.join("."));
        return {
          outcome: "answered",
          text: `Not a valid ${TALK_RECORD_TOOL} call (${fields.filter(Boolean).join(", ") || "input"}); call it again with what it takes.`,
          is_error: true,
        };
      }
      const { words, until } = parsed.data;
      const sought = words?.split(/\s+/).map(folded);
      const found: TalkMessage[] = [];
      let unread = 0;
      let olderThan: string | null = parsed.data.older_than ?? null;
      for (let page = 0; page < SEARCHED_PAGES; page += 1) {
        const read = await deps.record.page({
          workspaceId: turn.workspaceId,
          conversationId: turn.conversationId,
          turnId: turn.turnId,
          limit: sought === undefined ? SHOWN : SEARCHED_PAGE,
          ...(olderThan === null ? {} : { olderThan }),
          ...(until === undefined ? {} : { until: new Date(until) }),
        });
        const texts = await withTalkPosts(deps.postTexts, turn, read.messages);
        unread += texts.unread.size;
        olderThan = read.olderThan;
        found.push(
          ...texts.messages
            .filter(
              ({ said, answer }) =>
                sought === undefined ||
                sought.some((word) =>
                  folded(`${said ?? ""}\n${answer?.text ?? ""}`).includes(word),
                ),
            )
            .reverse(),
        );
        if (
          sought === undefined ||
          olderThan === null ||
          found.length >= SHOWN
        ) {
          break;
        }
      }
      const shown = found.slice(0, SHOWN);
      const text = fittedReadResult(
        {
          read: "earlier_talk",
          // Not the same as none: the model says so rather than "never said".
          ...(unread === 0 ? {} : { could_not_be_read_now: unread }),
        },
        "messages",
        shown.map(({ id, at, said, answer }) => ({
          id,
          at: at.toISOString(),
          person: said === null ? null : cut(said),
          you: answer === null ? null : cut(answer.text),
        })),
        (items) => {
          items.pop();
        },
      );
      const result = JSON.parse(text) as { messages: { id: string }[] };
      const kept = shown.slice(0, result.messages.length);
      const next =
        kept.length < found.length ? (kept.at(-1)?.id ?? null) : olderThan;
      const keys = kept.flatMap(talkMessageSources);
      const said = kept.flatMap(({ answer }) =>
        answer === null ? [] : [answer.held],
      );
      if (tellsMoreThan(keys, said)) {
        await deps.turns.markNotesRead(turn.turnId);
      }
      const answersOf = kept.flatMap(({ answer }) => answer?.turnId ?? []);
      if (
        !(await deps.turns.markInternalRead(turn.turnId)) ||
        (keys.length + answersOf.length > 0 &&
          !(await deps.turns.addDirectSources(
            turn.turnId,
            keys,
            [],
            false,
            answersOf,
          )))
      ) {
        return { outcome: "not_holder" };
      }
      return {
        outcome: "answered",
        text: [
          text,
          ...(next === null ? [] : [JSON.stringify({ older_than: next })]),
          ...((await deps.turns.readTooMuch(turn.turnId))
            ? [TURN_READ_TOO_MUCH]
            : []),
        ].join("\n"),
        is_error: false,
      };
    },
  };
}
