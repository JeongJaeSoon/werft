import {
  markViewSeenRequestSchema,
  viewMarkParamsSchema,
  viewMarkResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

const VIEW_MARKS_VIEW_PARAMETER = "The console view: `home`.";

export const viewMarksApi = defineApi({
  readViewMark: {
    method: "get",
    path: "/v1/auth/me/view-marks/{view}",
    params: viewMarkParamsSchema,
    parameters: { view: VIEW_MARKS_VIEW_PARAMETER },
    tag: "Auth",
    summary: "When the signed-in user last saw a console view",
    description:
      "The time the signed-in user last marked `view` seen, or null before they first did. It is kept for the user in this workspace, not for the browser, so every device reads the same. The only view is `home`. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: viewMarkResponseSchema,
      description: "The user's mark for the view.",
      example: { view: "home", seen_at: "2026-10-12T08:30:00Z" },
    },
    errors: [401, 403, 404, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
      NOT_FOUND: "`view` is not a console view that keeps a mark.",
    },
  },
  markViewSeen: {
    method: "put",
    path: "/v1/auth/me/view-marks/{view}",
    params: viewMarkParamsSchema,
    parameters: { view: VIEW_MARKS_VIEW_PARAMETER },
    tag: "Auth",
    summary: "Mark a console view seen up to a time",
    description:
      "Moves the signed-in user's mark for `view` forward to `seen_at` and answers the mark as stored. A time before the stored mark changes nothing and answers the stored mark; a time ahead of the server's clock is stored as the server's present time. Sending the same time again answers the same. Writes no receipt.",
    auth: "session",
    body: markViewSeenRequestSchema,
    requestExample: { seen_at: "2026-10-12T08:30:00Z" },
    success: {
      status: 200,
      schema: viewMarkResponseSchema,
      description: "The mark as stored after the request.",
      example: { view: "home", seen_at: "2026-10-12T08:30:00Z" },
    },
    errors: [400, 401, 403, 404, 413, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
      NOT_FOUND: "`view` is not a console view that keeps a mark.",
    },
    idempotent: false,
  },
});
