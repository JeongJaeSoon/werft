import { SEND_DRAFT_REQUEST_TOOL, SEND_DRAFT_TOOL } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { checkedAside, holdsUnseen, maskForReader } from "@werft-ai/system";
import { z } from "zod";
import {
  type AuthorizationPolicy,
  type Caller,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import {
  errorResult,
  type WerftMcpCall,
  type WerftMcpPart,
  type WerftMcpToolResult,
  werftTool,
} from "../extensions/index.ts";
import { DRAFT_CHANGED, type SessionService } from "../sessions/index.ts";
import type { SessionPlaceObserver } from "../sessions/ports/session-place-observer.ts";
import {
  type GivingDeps,
  type Handing,
  handingTurnOf,
  handoffWriting,
  noTurn,
  said,
  usableAgentsOf,
} from "./giving-tools.ts";
import { askerCaller } from "./handoff-pass.ts";
import {
  HANDOFF_AGENTS_TOOL,
  SEND_TO_SESSION_TOOL,
  START_TEAM_SESSION_TOOL,
} from "./handoff-tool-names.ts";
import type {
  AssistantDraftStore,
  DraftTo,
  OpenDraft,
} from "./ports/assistant-drafts.ts";
import type { HandoffCallStore } from "./ports/handoff-calls.ts";
import type { HandoffConfirmationStore } from "./ports/handoff-confirmations.ts";

// The assistant sends its person's words to a session there is, or begins one
// the team sees. Where the person alone reads, it goes at once; anywhere else
// only the very text they were shown, to the place and the people they were
// shown, once they pressed send. The server asks and judges that, not the
// model: whatever a tool was told to do, nothing goes without it.

const message = handoffWriting.describe(
  "All that is sent, as people there read it under the person's name. Keep apart what the person said, what you found and what you think, each on a line of its own that says so. Write no password, key or token.",
);

const notThere = (what: string) =>
  errorResult(agentError("NOT_FOUND", { fill: { what } }));
const NO_SESSION = "session with that id that the person may write to";
const NO_AGENT = `agent with that id among those \`${HANDOFF_AGENTS_TOOL}\` lists`;
const missing = (to: DraftTo) =>
  notThere("sessionId" in to ? NO_SESSION : NO_AGENT);

export function assistantDraftsPart(deps: {
  store: Pick<HandoffCallStore, "callingTurn"> &
    Pick<HandoffConfirmationStore, "spend">;
  drafts: AssistantDraftStore;
  agents: GivingDeps["agents"];
  authorization: AuthorizationPolicy;
  place: SessionPlaceObserver;
  sessions: Pick<SessionService, "createSession" | "appendMessage">;
  /** As the handoff pass's. */
  readBefore(sources: readonly unknown[]): unknown;
}): WerftMcpPart {
  const { store, drafts, sessions } = deps;

  /** Whether the person may write there now, asked of Slack where it tells. */
  async function reaches(
    to: DraftTo,
    turn: Handing,
    caller: Caller,
  ): Promise<boolean> {
    if ("agentId" in to) {
      const usable = await usableAgentsOf(deps.agents, turn, caller);
      return (
        Array.isArray(usable) && usable.some(({ id }) => id === to.agentId)
      );
    }
    if (
      !(await wouldAllow(deps.authorization, caller, "session.submit", {
        kind: "session",
        id: to.sessionId,
      }))
    ) {
      return false;
    }
    await deps.place.observe(to, { asked: [], staleOnly: false });
    return true;
  }

  const unsendable = async (text: string) => {
    if (holdsUnseen(text)) return errorResult(agentError("TEXT_UNSEEN"));
    return (await checkedAside(() => maskForReader(text))) === text
      ? null
      : errorResult(agentError("TEXT_HIDDEN"));
  };

  /** Sends one that may go, or tells the assistant to have its person asked. */
  async function offer(
    to: DraftTo,
    text: string,
    call: WerftMcpCall,
    changedOnce = false,
  ): Promise<WerftMcpToolResult> {
    const turn = handingTurnOf(await store.callingTurn(call));
    if ("content" in turn) return turn;
    const { workspaceId, asker } = turn;
    const caller = askerCaller(workspaceId, asker, call.requestId);
    if (!(await reaches(to, turn, caller))) return missing(to);
    const refused = await unsendable(text);
    if (refused !== null) return refused;
    const prepared = await drafts.prepare({
      workspaceId,
      from: { sessionId: turn.sessionId, turnSequence: turn.sequence },
      asker,
      to,
      text,
    });
    switch (prepared.outcome) {
      case "stopped":
        return noTurn();
      case "not_found":
        return missing(to);
      case "sent_before":
        return said(
          `This very text went there in this turn already, to session ${prepared.sessionId}. Nothing was sent again.`,
        );
      case "ready": {
        const { draft, asks } = prepared;
        if (!asks) return send(draft, text, turn, caller, call, changedOnce);
        return errorResult(
          agentError(changedOnce ? "DRAFT_CHANGED" : "DRAFT_ASKS_FIRST", {
            fill: { tool: SEND_DRAFT_TOOL, draft: draft.id },
          }),
        );
      }
    }
  }

  async function send(
    draft: OpenDraft,
    text: string,
    turn: Handing,
    caller: Caller,
    call: WerftMcpCall,
    changedOnce: boolean,
  ): Promise<WerftMcpToolResult> {
    const { to } = draft;
    const input = {
      idempotencyKey: draft.id,
      draftId: draft.id,
      readBefore: deps.readBefore([draft.sources]),
    };
    try {
      if ("sessionId" in to) {
        await sessions.appendMessage(caller, to.sessionId, {
          ...input,
          body: { message: text, mode: "enqueue" },
        });
        return said(
          "Sent. What comes back is answered in that session's own thread and not here: say so, with the link to it.",
        );
      }
      const { session_id } = await sessions.createSession(caller, {
        ...input,
        body: { agent_id: to.agentId, message: text },
        ...(turn.toldChannels !== null && {
          closedToGuests: turn.toldChannels,
        }),
      });
      return said(
        `Sent. The session is ${session_id}, and its team sees it. Finish this turn: a new one starts here once that work is over.`,
      );
    } catch (error) {
      if (!(error instanceof SessionServiceError)) throw error;
      const details = error.details as { reason_code?: unknown } | null;
      const changed = details?.reason_code === DRAFT_CHANGED;
      await drafts.notSent(draft.id, changed ? "changed" : "refused");
      if (changed && !changedOnce) return offer(to, text, call, true);
      if (changed || error.code === "NOT_FOUND") return missing(to);
      return errorResult(
        agentError("DRAFT_REFUSED", { fill: { why: error.message } }),
      );
    }
  }

  const ofAssistant = ({ sessionId }: WerftMcpCall) =>
    drafts.ofAssistant(sessionId);

  return {
    tools: [
      {
        ...werftTool({
          name: SEND_TO_SESSION_TOOL,
          description:
            "Sends a message to a session there is, in the name of the person you work for, when they ask you to pass something on to work that goes on already. Find the session with `find_work`. Where others read the session, nothing goes yet: you are told how to have the person see the text and send it. What that session answers stays in its own thread.",
          input: z.strictObject({
            session_id: z.uuid().describe("The session's id."),
            message,
          }),
          call: ({ session_id, message: text }, call: WerftMcpCall) =>
            offer({ sessionId: session_id }, text, call),
        }),
        writes: true,
        availableTo: ofAssistant,
      },
      {
        ...werftTool({
          name: START_TEAM_SESSION_TOOL,
          description:
            "Begins a session of another agent that its team sees, with this as its first message, in the name of the person you work for. Use it only when they want the team to see the work; for anything else hand the work on, which only they see. Nothing goes yet: you are told how to have the person see the text and send it. A new turn starts here once that work is over.",
          input: z.strictObject({
            agent_id: z
              .uuid()
              .describe(`An id that \`${HANDOFF_AGENTS_TOOL}\` answered.`),
            message,
          }),
          call: ({ agent_id, message: text }, call: WerftMcpCall) =>
            offer({ agentId: agent_id }, text, call),
        }),
        writes: true,
        availableTo: ofAssistant,
      },
      {
        ...werftTool({
          name: SEND_DRAFT_TOOL,
          description: `Shows the person the text, where it goes and who reads it there, and sends it once they press send. Call it only when \`${SEND_TO_SESSION_TOOL}\` or \`${START_TEAM_SESSION_TOOL}\` told you to, with the draft it named and the same message. When they do not send it, or nobody answers, nothing went: do not try another way.`,
          input: z.strictObject({
            draft_id: z.uuid().describe("The draft you were told."),
            message: handoffWriting.describe("The same message."),
          }),
          async call({ draft_id, message: text }, call: WerftMcpCall) {
            const turn = handingTurnOf(await store.callingTurn(call));
            if ("content" in turn) return turn;
            const { sessionId, attemptId } = call;
            const found = await drafts.draftOf(sessionId, draft_id);
            if (found === null) return notThere("draft with that id");
            if (found.state === "sent") {
              return said(
                `It went already, to session ${found.sessionId}. Nothing was sent again.`,
              );
            }
            const input = { draft_id, message: text };
            const allow = await store.spend(
              { sessionId, attemptId },
              {
                tool: SEND_DRAFT_REQUEST_TOOL,
                inputHash: approvalInputHash(SEND_DRAFT_REQUEST_TOOL, input),
              },
            );
            // What goes is what was on the card, whoever asked for it.
            const { asker, workspaceId } = turn;
            if (
              allow === null ||
              allow.userId !== asker.userId ||
              !("draft_id" in allow.shown) ||
              allow.shown.draft_id !== draft_id ||
              allow.shown.message !== text
            ) {
              return errorResult(agentError("DRAFT_NOT_ALLOWED"));
            }
            const { draft, state } = found;
            await drafts.allowed(draft.id, allow.requestId);
            const caller = askerCaller(workspaceId, asker, call.requestId);
            if (state !== "open" || !(await reaches(draft.to, turn, caller))) {
              await drafts.notSent(draft.id, "refused");
              return missing(draft.to);
            }
            return (
              (await unsendable(text)) ??
              send(draft, text, turn, caller, call, false)
            );
          },
        }),
        writes: true,
        availableTo: ofAssistant,
        asksPerson: async () => true,
      },
    ],
  };
}
