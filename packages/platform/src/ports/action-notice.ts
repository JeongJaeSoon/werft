/**
 * What an `action_notice` row tells the thread. One row per result, keyed
 * `action:<push request id>:<result>`, so a result is told at most once. A
 * push that ends before it became a request (`push_cancelled`) has no push
 * request id and is keyed by its intent instead (`intentNoticeDedupeKey`).
 */
export const ACTION_NOTICE_RESULTS = [
  "pushed",
  "push_failed",
  "opened",
  "pr_updated",
  "pr_failed",
  "pr_closed",
  "pr_uncertain",
  "push_cancelled",
] as const;
export type ActionNoticeResult = (typeof ACTION_NOTICE_RESULTS)[number];

/**
 * The facts a notice states. Only platform-made values go in: ids, branch
 * names, numbers, and the public codes of a refusal or a stage error. No
 * text an agent or a forge wrote reaches a notice, but for the paths in
 * `files`, which are shown as code.
 */
export type ActionNotice = {
  result: ActionNoticeResult;
  /** `owner/name` from the catalog; the catalog id when it has none. */
  repository: string;
  branch: string;
  /** Absent for a push that ended before a commit was pinned to a request. */
  commit?: string;
  number?: number;
  url?: string;
  /** A refusal or stage error code. */
  reason?: string;
  /** The files whose names kept a push back. */
  files?: readonly string[];
};
