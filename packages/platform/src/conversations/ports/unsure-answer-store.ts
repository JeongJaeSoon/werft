/**
 * An answer nobody asked for whose send ended without Slack's word: Slack may
 * hold it or not.
 */
export type UnsureAnswer = {
  outboxId: string;
  /** Its sends so far: a change to the row holds only while it is these. */
  attempts: number;
  workspaceId: string;
  appId: string;
  /** The agent's own user in Slack; null when the install never said. */
  botUserId: string | null;
  channelId: string;
  threadTs: string;
  /** When it was queued: no post of it is older. */
  queuedAt: Date;
  /** Past ANSWER_RESUME_MS of the post it answers. */
  late: boolean;
};

/** What was found of one: gone from Slack, or no telling (or Slack has it). */
export type UnsureAnswerFound = "not_sent" | "unconfirmed";

export interface UnsureAnswerStore {
  /** Those due a look, oldest first; each till `settle` ends it. */
  due(limit: number): Promise<UnsureAnswer[]>;
  /** `not_sent`: it is sent again, checked as any send; `unconfirmed`: never. */
  settle(answer: UnsureAnswer, found: UnsureAnswerFound): Promise<void>;
  /** Looked at no sooner than `ms` from now. */
  putOff(answer: UnsureAnswer, ms: number): Promise<void>;
}
