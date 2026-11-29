import {
  type OriginRef,
  type SlackMessageRef,
  slackMessageRefSchema,
} from "@werft-ai/contracts";
import type {
  SessionInputOrigin,
  TurnInputTopic,
} from "../sessions/ports/session-unit-of-work.ts";
import type { StoredSourceSet } from "./source-sets.ts";

/**
 * What Slack's part in the acceptance takes of an input from a Slack message,
 * beside the message.
 */
export type MessageIntake = {
  /** The topic the message is taken into, and how the agent took it. */
  topic?: TurnInputTopic;
  /**
   * What the conversation turn that handed the input on read: a task's
   * first turn, or a turn handed to a session.
   */
  sources?: StoredSourceSet | null;
};

/** The origin of an input from the Slack message `message`. */
export function messageOrigin(
  message: SlackMessageRef,
  intake: MessageIntake = {},
): SessionInputOrigin {
  return { surface: "slack", ref: message as unknown as OriginRef, intake };
}

/**
 * A Slack origin read back: null when it is another surface's, or its
 * message or intake cannot be read.
 */
export function readMessageOrigin(
  origin: SessionInputOrigin,
): { message: SlackMessageRef; intake: MessageIntake } | null {
  if (origin.surface !== "slack") return null;
  if (!slackMessageRefSchema.safeParse(origin.ref).success) return null;
  const intake = origin.intake === undefined ? {} : origin.intake;
  if (!isIntake(intake)) return null;
  return { message: origin.ref as unknown as SlackMessageRef, intake };
}

function isIntake(value: unknown): value is MessageIntake {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const { topic, sources, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    (topic === undefined || isTopic(topic)) &&
    (sources === undefined || sources === null || isSources(sources))
  );
}

function isTopic(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { topicId, engagement } = value as Record<string, unknown>;
  return typeof topicId === "string" && typeof engagement === "string";
}

function isSources(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { direct, inherited } = value as Record<string, unknown>;
  return Array.isArray(direct) && Array.isArray(inherited);
}
