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
   * Whether everyone who reads the Slack channels the turn's answer lands in
   * is known, now, to be of the company; true for a turn in none.
   */
  companyOnly: boolean;
  /**
   * Whether everyone whose words the turn takes in is known to be inside the
   * agent now: an admin of it, or one of its managing team.
   */
  askedInside: boolean;
  /** Where the turn's message, or any before it in the session, was written. */
  turnOrigin: "direct_message" | "other";
  preview: boolean;
  conversation: boolean;
  /** An earlier turn of the session was handed out below read-write, or before turns were judged. */
  earlierBelowReadWrite: boolean;
};

/**
 * How the agent's memory folder reaches the turn: never above the agent's
 * setting or the workspace ceiling, and not at all for a turn someone outside
 * the agent asked for, or someone outside the company reads, or may. It is
 * read-write only for a member's turn in a session the whole workspace sees,
 * with nothing said in a direct message. Within a session it only goes down:
 * what a read-only turn let in stays in the transcript for later turns to
 * write down.
 */
export function turnMemoryAccess(place: MemoryTurnPlace): MemoryAccess {
  const inCompany =
    place.companyOnly &&
    place.scope !== "unknown" &&
    (place.slackUserKind === null || place.slackUserKind === "member");
  if (!inCompany || !place.askedInside) return "off";
  const open =
    place.scope === "workspace" &&
    place.requesterKind === "user" &&
    place.turnOrigin === "other" &&
    !place.preview &&
    !place.conversation &&
    !place.earlierBelowReadWrite;
  return lowestMemoryAccess(
    lowestMemoryAccess(place.agentAccess, place.ceiling),
    open ? "read_write" : "read_only",
  );
}
