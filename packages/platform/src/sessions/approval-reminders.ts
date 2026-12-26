import { relationHolds, type UserId } from "@werft-ai/contracts";
import {
  type ApproverCandidate,
  approverRule,
} from "../access-control/index.ts";
import type { ApprovalPlace } from "./ports/session-share-store.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How long after a turn parks its agent's admins are reminded. */
export const APPROVAL_REMINDER_FIRST_MS = 4 * HOUR_MS;
/** How often after that everyone who may answer is reminded. */
export const APPROVAL_REMINDER_EVERY_MS = DAY_MS;
/** How long before the parked group expires its last reminder goes. */
export const APPROVAL_REMINDER_LAST_MS = DAY_MS;

/**
 * Where a parked group's approval wait stands: `parked` from the park on,
 * `first` from four hours after it, `day_<n>` from each day after that,
 * and `last` for the day before it expires. `expired` is the line that it
 * lapsed unanswered and its turn went on with the denials, which no wait is
 * at: the expiry says it.
 */
export type ApprovalReminderStage =
  | "parked"
  | "first"
  | `day_${number}`
  | "last"
  | "expired";

export type ApprovalReminderFacts = {
  /** When the group's turn parked: its earliest request's park. */
  parkedAt: Date;
  /** When the group's first request lapses. */
  expiresAt: Date;
  now: Date;
  /**
   * The group still waits on a person: a request of it unanswered and the
   * session paused by the platform on it, not by a person.
   */
  waiting: boolean;
};

/**
 * The stage the group's wait is at now; null once it waits no more or has
 * expired. One stage at a time: a pass that comes late finds the stage it
 * is at, not the ones it missed.
 */
export function reminderStage(
  facts: ApprovalReminderFacts,
): ApprovalReminderStage | null {
  if (!facts.waiting) return null;
  const now = facts.now.getTime();
  const expires = facts.expiresAt.getTime();
  if (now >= expires) return null;
  if (now >= expires - APPROVAL_REMINDER_LAST_MS) return "last";
  const since = now - facts.parkedAt.getTime();
  if (since < APPROVAL_REMINDER_FIRST_MS) return "parked";
  if (since < APPROVAL_REMINDER_FIRST_MS + APPROVAL_REMINDER_EVERY_MS) {
    return "first";
  }
  return `day_${Math.floor((since - APPROVAL_REMINDER_FIRST_MS) / APPROVAL_REMINDER_EVERY_MS)}`;
}

/**
 * What a pass sends for the group: the stage it is at, and the park's own
 * line first if that never went, so a pass after an outage still tells the
 * requester the work stopped.
 */
export function remindersDue(
  facts: ApprovalReminderFacts,
): ApprovalReminderStage[] {
  const stage = reminderStage(facts);
  if (stage === null) return [];
  return stage === "parked" ? ["parked"] : ["parked", stage];
}

export type ApprovalReminderRecipient = {
  userId: UserId;
  /** The requester, or one of the agent's admins who is not. */
  as: "requester" | "agent_admin";
};

/**
 * Who the stage is told to, among the people who may answer the request
 * where it was asked (`approversOf`): the park and the expiry to its
 * requester, the first
 * reminder to the agent's admins, each later one to both. Where the
 * approver table names no requester (a scheduled run), the agent's admins
 * take the requester's part; where it names no admins (a DM), the requester
 * takes theirs. A workspace admin who is neither is not reminded.
 */
export function reminderRecipients(
  stage: ApprovalReminderStage,
  input: {
    place: ApprovalPlace;
    requesterUserId: string | null;
    approvers: readonly ApproverCandidate[];
  },
): ApprovalReminderRecipient[] {
  const rule = approverRule(input.place);
  const requester = input.requesterUserId?.toLowerCase() ?? null;
  const people = input.approvers.map((person) => ({
    userId: person.userId.toLowerCase() as UserId,
    as:
      person.userId.toLowerCase() === requester
        ? ("requester" as const)
        : relationHolds("agent", person.agentRelation, "team_member")
          ? ("agent_admin" as const)
          : null,
  }));
  const requesters = people.filter((person) => person.as === "requester");
  const admins = people.filter((person) => person.as === "agent_admin");
  const told =
    stage === "parked" || stage === "expired"
      ? rule.requester
        ? requesters
        : admins
      : stage === "first"
        ? rule.agent
          ? admins
          : requesters
        : [...requesters, ...admins];
  return told.map(({ userId, as }) => ({
    userId,
    as: as as ApprovalReminderRecipient["as"],
  }));
}

/** The outbox key prefix every approval wait's row carries. */
export const APPROVAL_WAIT_DEDUPE_PREFIX = "approval_wait:";

/**
 * One row per group, stage and person, and per thread for a thread's line:
 * the same key twice enqueues once.
 */
export function approvalWaitDedupeKey(input: {
  turnRowId: number;
  stage: ApprovalReminderStage;
  userId: UserId;
  sessionLinkId?: string;
}): string {
  const key = `${APPROVAL_WAIT_DEDUPE_PREFIX}${input.turnRowId}:${input.stage}:${input.userId}`;
  return input.sessionLinkId === undefined
    ? key
    : `${key}:${input.sessionLinkId}`;
}
