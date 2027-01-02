import {
  listSessionCheckpointsQuerySchema,
  listSessionCheckpointsResponseSchema,
  listSessionOutputsResponseSchema,
  sessionIdParamsSchema,
  sessionOutputParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_SESSION_ID } from "../shared.ts";

export const outputsApi = defineApi({
  listSessionOutputs: {
    method: "get",
    path: "/v1/sessions/{id}/outputs",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "Files the session left under out/ at its latest checkpoint",
    description:
      "Lists the files under the workspace's `out/` directory as the session's latest committed checkpoint recorded them: `path` (relative to the workspace, starting with `out/`), `bytes` and `sha256`. A file over the output limits is listed with `omitted: too_large` and `sha256: null`; its bytes were not kept, so it cannot be downloaded. A file whose retention period is over (`output_retention_days` of the workspace) is listed with `expired: true` and `sha256: null`, and cannot be downloaded either. A file written after the latest checkpoint is not listed until the next one commits. A session with no committed checkpoint answers an empty list with `checkpoint_revision: null`. Download a listed file with `GET /v1/sessions/{id}/outputs/{path}`. Reading changes nothing.",
    scope: "read",
    success: {
      status: 200,
      schema: listSessionOutputsResponseSchema,
      description: "The outputs of the session's latest committed checkpoint.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        checkpoint_revision: 2,
        items: [
          {
            path: "out/report.md",
            bytes: 2048,
            sha256:
              "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
            omitted: null,
          },
          {
            path: "out/recording.mp4",
            bytes: 734003200,
            sha256: null,
            omitted: "too_large",
          },
        ],
      },
    },
    errors: [401, 404, 409, 503],
    errorCodes: { 409: ["CHECKPOINT_UNAVAILABLE"] },
    errorNotes: {
      CHECKPOINT_UNAVAILABLE:
        "The latest checkpoint's manifest is missing, damaged or unreadable; `message` names it.",
    },
  },
  downloadSessionOutput: {
    method: "get",
    path: "/v1/sessions/{id}/outputs/{path}",
    params: sessionOutputParamsSchema,
    parameters: {
      path: "The `path` the outputs list gives, percent-encoded as one segment (`out/report.md` is `out%2Freport.md`).",
    },
    tag: "Sessions",
    summary: "Download one file the session left under out/",
    description:
      "Streams one file that `GET /v1/sessions/{id}/outputs` lists, as `application/octet-stream` with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`. `{path}` is the listed `path` exactly, percent-encoded as one path segment (`out/report.md` is `out%2Freport.md`). The bytes are the ones the checkpoint verified; if the store no longer holds them the transfer ends early with an error rather than completing with other bytes, so check the length (or `sha256`) of what arrived. A path the list does not name, a file listed with `omitted` or `expired`, or a session with no committed checkpoint answers 404.",
    scope: "read",
    success: {
      status: 200,
      download: true,
      description: "The file's bytes.",
    },
    errors: [401, 404, 409, 503],
    errorCodes: { 409: ["CHECKPOINT_UNAVAILABLE"] },
    errorNotes: {
      NOT_FOUND:
        "Also when the path is not listed, is listed as `omitted` or `expired`, or the session has no committed checkpoint.",
      CHECKPOINT_UNAVAILABLE:
        "The latest checkpoint's manifest or this file's stored object is missing, damaged or unreadable; `message` names it.",
    },
  },
  listSessionCheckpoints: {
    method: "get",
    path: "/v1/sessions/{id}/checkpoints",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "The session's checkpoints and what each changed",
    description:
      "Lists the session's committed checkpoints newest first, `limit` per page (default 20, at most 50); pass `next_cursor` back as `cursor` for the next page. Each names the revision it was built on (`parent_revision`, null for the first of a history: the session's first, or the first after start_fresh), the turn and attempt that committed it (null on checkpoints from before attempts were recorded), and whether it is the session's `current` one, `retired` by a start_fresh, or `collected` (its stored objects removed; it can no longer be restored). `changes` is what the checkpoint's workspace changed against its parent, or against the commit the branch shares with its upstream for the first of a history, as git counted it when the control plane verified the checkpoint: `files_changed`, `additions` and `deletions` count every file, `files` names up to 200 of them and `more_files` says how many it leaves out. `withheld` counts those of `more_files` that are not named because the request they came of was deleted in Slack, with why. A binary file has null counts. A file git does not track counts as added with null counts (`untracked: true`) and adds nothing to the line totals. A rename is one file with `previous_path`. Paths longer than 512 characters are cut. `changes` is null when nothing was counted: a session without a repository, a count that failed or ran out of time, a base that could not be read, or a checkpoint from before counting began. Reading changes nothing.",
    scope: "read",
    auth: "session",
    query: listSessionCheckpointsQuerySchema,
    success: {
      status: 200,
      schema: listSessionCheckpointsResponseSchema,
      description: "One page of the session's checkpoints.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        current_revision: 3,
        items: [
          {
            revision: 3,
            parent_revision: 2,
            turn_id: "4",
            attempt_id: "att_01",
            committed_at: "2026-10-11T08:20:00Z",
            model: "claude-sonnet-5-6",
            current: true,
            retired: false,
            collected: false,
            changes: {
              files_changed: 3,
              additions: 42,
              deletions: 7,
              files: [
                {
                  path: "src/api.ts",
                  previous_path: null,
                  additions: 40,
                  deletions: 7,
                  binary: false,
                  untracked: false,
                },
                {
                  path: "docs/logo.png",
                  previous_path: null,
                  additions: null,
                  deletions: null,
                  binary: true,
                  untracked: false,
                },
                {
                  path: "src/routes.ts",
                  previous_path: "src/router.ts",
                  additions: 2,
                  deletions: 0,
                  binary: false,
                  untracked: false,
                },
              ],
              more_files: 0,
            },
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 404, 503],
  },
});
