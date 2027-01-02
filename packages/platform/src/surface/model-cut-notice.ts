import type { ModelCutCause } from "@werft-ai/contracts";

/**
 * One post in the session's thread per message that met the stop: `turnId`
 * is the newest one waiting when a claim gave the session up, so the same
 * message is told of once and the next one again. Without it (an attempt the
 * proxy cut), one post however many attempts are cut.
 */
export function modelCutDedupeKey(
  workspaceId: string,
  sessionId: string,
  sessionLinkId: string,
  turnId?: string | null,
): string {
  const thread = `model-not-allowed:${workspaceId}:${sessionId}:${sessionLinkId}`;
  return turnId ? `${thread}:${turnId}` : thread;
}

/** The `error` event's own message, in the language API errors use. */
export function modelCutEventMessage(
  model: string,
  cause: ModelCutCause,
): string {
  return cause === "model_removed"
    ? `The model ${model} is no longer on its connection's model list, so the session takes no new turn; the messages sent wait, and run once the model is listed again and one more message is sent`
    : `The model connection that served ${model} is gone, so its model requests were blocked`;
}
