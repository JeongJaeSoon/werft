import type {
  MemoryAccess,
  RequesterKind,
  SessionShareScope,
  SlackUserKind,
} from "@werft-ai/contracts";
import { lowestMemoryAccess } from "./document-machine.ts";

/**
 * What a turn's memory access is judged on when it is handed out. A value
 * that could not be read is `unknown`, and judges as the narrowest place.
 */
export type MemoryTurnPlace = {
  agentAccess: MemoryAccess;
  ceiling: MemoryAccess;
  scope: SessionShareScope | "unknown";
  requesterKind: RequesterKind | "unknown";
  /** The widest kind among the turn's Slack authors; null for no Slack person. */
  slackUserKind: SlackUserKind | "unknown" | null;
  /**
   * Whether another organization shares a Slack channel the session is in;
   * `stale` when it was told it does not too long ago to go by.
   */
  slackPlace: "internal" | "external" | "unconfirmed" | "stale";
  /** Where the turn's message, or any before it in the session, was written. */
  turnOrigin: "direct_message" | "other";
  preview: boolean;
  conversation: boolean;
  /** An earlier turn of the session was handed out below read-write, or before turns were judged. */
  earlierBelowReadWrite: boolean;
};

/** A place that closes nothing, for a judgment of one part of it alone. */
export const OPEN_MEMORY_PLACE = {
  scope: "workspace",
  requesterKind: "user",
  slackUserKind: null,
  slackPlace: "internal",
  turnOrigin: "other",
  preview: false,
  conversation: false,
  earlierBelowReadWrite: false,
} satisfies Omit<MemoryTurnPlace, "agentAccess" | "ceiling">;

/**
 * How the agent's memory folder reaches the turn: never above the agent's
 * setting or the workspace ceiling, and read-write only for a member's turn
 * in a session the whole workspace sees, with no one from outside in it and
 * nothing said in a direct message. Within a session it only goes down: what a
 * read-only turn let in stays in the transcript for later turns to write down.
 */
export function turnMemoryAccess(place: MemoryTurnPlace): MemoryAccess {
  const cap = lowestMemoryAccess(place.agentAccess, place.ceiling);
  const open =
    place.scope === "workspace" &&
    place.requesterKind === "user" &&
    (place.slackUserKind === null || place.slackUserKind === "member") &&
    place.slackPlace === "internal" &&
    place.turnOrigin === "other" &&
    !place.preview &&
    !place.conversation &&
    !place.earlierBelowReadWrite;
  return lowestMemoryAccess(cap, open ? "read_write" : "read_only");
}
