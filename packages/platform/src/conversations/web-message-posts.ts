import {
  type DmNotStartedReason,
  type PostDmMessageRequest,
  type PostDmMessageResponse,
  type StartDmTaskDraftResponse,
  textWithFileNames,
} from "@werft-ai/contracts";
import { NOT_FOUND, SessionServiceError } from "../access-control/index.ts";
import type { AgentRecord } from "../agents/ports/agent-store.ts";
import { fileUnavailable, type MessageFileStore } from "../sessions/index.ts";
import type { ConversationInputStore } from "./ports/conversation-input-store.ts";
import {
  type createWebInputService,
  invalidWebInputField,
  type WebInputTurnStart,
} from "./web-inputs.ts";
import type { WebTaskDraftStart } from "./web-task-drafts.ts";

// An existing code with its reason, not a new one: a new error code value
// reaches the worker protocol's compatibility list.
export const dmOff = () =>
  new SessionServiceError(
    "AGENT_NOT_RUNNABLE",
    "This agent is not taking one-to-one conversations",
    undefined,
    { reason_code: "dm_off" },
  );

/**
 * The text a message is taken with, its files named in it, by the receipt's
 * own checks: refused, nothing is kept, its conversation included.
 */
export async function webMessageText(
  files: Pick<MessageFileStore, "namesOf">,
  owner: { workspaceId: string; userId: string },
  request: Pick<PostDmMessageRequest, "client_message_id" | "body"> & {
    file_ids?: PostDmMessageRequest["file_ids"];
  },
): Promise<string> {
  const fileIds = request.file_ids ?? [];
  const names = fileIds.length === 0 ? [] : await files.namesOf(owner, fileIds);
  if (names === null) throw fileUnavailable();
  const text = textWithFileNames(request.body, names);
  const invalid = invalidWebInputField({
    clientMessageId: request.client_message_id,
    body: text,
  });
  if (invalid !== null) {
    throw new SessionServiceError("BAD_REQUEST", `Invalid ${invalid}`);
  }
  return text;
}

/** What the person is answered of the draft they started. */
export function draftAnswer(
  outcome: Awaited<ReturnType<WebTaskDraftStart>>,
): StartDmTaskDraftResponse {
  if (outcome === "not_found") throw NOT_FOUND();
  if (outcome === "conflict") {
    throw new SessionServiceError(
      "REVISION_CONFLICT",
      "This draft is not the one shown, or can no longer be started",
      undefined,
      { reason_code: "task_draft_changed" },
    );
  }
  return { state: "accepted" };
}

function notStarted(
  turn: WebInputTurnStart,
  record: AgentRecord,
): { reason: Exclude<DmNotStartedReason, "can_start"> } | null {
  const reason = ((): Exclude<DmNotStartedReason, "can_start"> | null => {
    switch (turn.outcome) {
      case "queued":
      case "duplicate":
        return null;
      case "unknown_agent":
        return "agent_deleted";
      case "agent_inactive":
        return record.agent.status === "archived"
          ? "agent_archived"
          : "agent_paused";
      case "rollout_off":
        return "rollout_not_on";
      case "no_active_release":
        return "no_active_settings";
      case "dm_off":
      case "connection_unavailable":
      case "too_long":
        return turn.outcome;
      // Another team took the agent over while the message was on its way.
      case "talk_closed":
        throw NOT_FOUND();
      case "unknown_conversation":
      case "unknown_input":
        throw new Error(`a taken input's turn start found ${turn.outcome}`);
    }
  })();
  return reason === null ? null : { reason };
}

/** What the person is answered of a message that was received, or refused. */
export async function webMessageAnswer(
  inputs: Pick<ConversationInputStore, "keepNotStarted">,
  workspaceId: string,
  record: AgentRecord,
  received: Awaited<
    ReturnType<ReturnType<typeof createWebInputService>["receive"]>
  >,
): Promise<PostDmMessageResponse> {
  switch (received.outcome) {
    case "taken":
    case "replayed": {
      const { receipt } = received;
      const refused = notStarted(received.turn, record);
      if (refused !== null) {
        // The answer stands without it: a read then judges the message
        // from the agent as it is, as one kept before this was.
        await inputs
          .keepNotStarted({
            workspaceId,
            inputId: receipt.inputId,
            reason: refused.reason,
          })
          .catch(() => undefined);
      }
      return {
        id: receipt.inputId,
        topic_id: receipt.topicId,
        seq: receipt.seq,
        mirror: receipt.slackMirror,
        not_started: refused,
      };
    }
    case "conflict":
      throw new SessionServiceError(
        "IDEMPOTENCY_CONFLICT",
        "This client_message_id was sent before with another body, file_ids or topic_id, or in another conversation",
      );
    case "invalid":
      throw new SessionServiceError("BAD_REQUEST", `Invalid ${received.field}`);
    case "refused":
      switch (received.reason) {
        case "dm_off":
          throw dmOff();
        case "topic_not_found":
          throw NOT_FOUND();
        case "file_unavailable":
          throw fileUnavailable();
        case "not_allowed":
        case "not_member":
        case "unlinked":
          throw new SessionServiceError(
            "FORBIDDEN",
            "This message may not be sent",
          );
      }
  }
}
