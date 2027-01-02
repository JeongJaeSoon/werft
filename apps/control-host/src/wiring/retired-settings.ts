// The installation settings this release no longer has, for an upgrade to name.
// The saved rows of those with a fixed value stay, so a rollback finds them.
import type { SessionArchiving } from "@werft-ai/contracts";
import { DEFAULT_WORKSPACE_GC_MIN_AGE_SEC } from "@werft-ai/contracts/execution";
import { SEAT_RULES } from "@werft-ai/platform";
import { INGEST_SIZES } from "../ingest/listener.ts";
import { PROPOSALS_CLOSED_PER_PASS } from "../reconciler/task-proposal-expiry.ts";

/** By old id, the value every installation has now. */
export const FIXED_SETTINGS: Readonly<Record<string, number>> = {
  event_replay_batch_bytes: 1024 * 1024,
  queue_long_turn_sec: SEAT_RULES.longTurnSec,
  queue_slot_hold_sec: SEAT_RULES.slotHoldSec,
  slack_channel_kind_check_utc_minute: 240,
  slack_input_hold_sec: 3600,
  slack_task_reply_wait_sec: 30,
  task_proposals_closed_per_pass: PROPOSALS_CLOSED_PER_PASS,
  trace_ingest_bytes_per_minute: INGEST_SIZES.maxBytesPerMinute,
  trace_ingest_request_bytes: INGEST_SIZES.maxRequestBytes,
  workspace_gc_min_age_sec: DEFAULT_WORKSPACE_GC_MIN_AGE_SEC,
};

/** What the two settings that became `session_archiving` started at. */
const MERGED_SETTINGS = {
  session_archive_after_days: 180,
  session_archive_dry_run: true,
} as const;

export type RetiredSetting = {
  setting: string;
  /** What was saved; null for a value no setting ever held. */
  saved: number | boolean | null;
  now: number | { session_archiving: SessionArchiving };
};

/** The saved values an upgrade to this release fixes, or keeps elsewhere. */
export function retiredSettingsIn(
  saved: Readonly<Record<string, unknown>>,
): RetiredSetting[] {
  const changed = (setting: string, start: unknown) =>
    setting in saved && saved[setting] !== start;
  const shown = (setting: string) => {
    const value = saved[setting];
    return typeof value === "number" || typeof value === "boolean"
      ? value
      : null;
  };
  // Read together with the two it was (`savedInstallationConfig`).
  const archiving = saved.session_archiving as SessionArchiving | undefined;
  return [
    ...Object.entries(FIXED_SETTINGS).flatMap(([setting, now]) =>
      changed(setting, now) ? [{ setting, saved: shown(setting), now }] : [],
    ),
    ...Object.entries(MERGED_SETTINGS).flatMap(([setting, start]) =>
      archiving !== undefined && changed(setting, start)
        ? [
            {
              setting,
              saved: shown(setting),
              now: { session_archiving: archiving },
            },
          ]
        : [],
    ),
  ];
}

export const retiredSettingNote = ({ setting, saved, now }: RetiredSetting) =>
  `${setting} is no longer a setting: ${saved ?? "an unreadable value"} becomes ${JSON.stringify(now)}`;
