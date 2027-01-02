import {
  type SlackLineCase,
  slackLineText,
  type UserLocale,
} from "@werft-ai/contracts";
import type { CheckpointSizeRefusal } from "@werft-ai/runtime-core";

/**
 * One post per stretch over the limit: the pointer does not move while every
 * capture is refused, and the next one that commits ends the stretch.
 */
export function checkpointStorageLimitDedupeKey(
  workspaceId: string,
  sessionId: string,
  pointerRevision: number,
  sessionLinkId: string,
): string {
  return `checkpoint-storage-limit:${workspaceId}:${sessionId}:${pointerRevision}:${sessionLinkId}`;
}

/** Once per session: a transcript only grows, so its end is told once. */
export function checkpointTranscriptFullDedupeKey(
  workspaceId: string,
  sessionId: string,
  sessionLinkId: string,
): string {
  return `checkpoint-transcript-full:${workspaceId}:${sessionId}:${sessionLinkId}`;
}

/**
 * Once per session, however often a transcript crosses the warning again
 * (a start_fresh retires the warning event, not this post).
 */
export function checkpointTranscriptNearFullDedupeKey(
  workspaceId: string,
  sessionId: string,
  sessionLinkId: string,
): string {
  return `checkpoint-transcript-near-full:${workspaceId}:${sessionId}:${sessionLinkId}`;
}

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** `checkpoint_workspace_limit_bytes` as a person reads it: 10GB, 512MB. */
export function storageLimitLabel(bytes: number): string {
  return bytes >= GIB
    ? `${Number((bytes / GIB).toFixed(1))}GB`
    : `${Number((bytes / MIB).toFixed(1))}MB`;
}

const COUNT = new Intl.NumberFormat("en-US");

/** What went over, or the whole workspace where the refusal names no size. */
export function checkpointStorageLimitNoticeText(
  locale: UserLocale,
  limitBytes: number,
  refusal?: CheckpointSizeRefusal,
): string {
  const say = (limit: string, of: SlackLineCase<"save.limit">) =>
    slackLineText(locale, "save.limit", { limit }, of);
  if (
    refusal === undefined ||
    refusal.kind === "transcript" ||
    refusal.kind === "transcript_part"
  ) {
    return say(storageLimitLabel(limitBytes), "workspace");
  }
  const { kind, allowed } = refusal;
  return say(
    kind === "untracked_files"
      ? COUNT.format(allowed)
      : storageLimitLabel(allowed),
    kind,
  );
}
