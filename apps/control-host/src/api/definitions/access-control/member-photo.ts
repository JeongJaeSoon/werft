import {
  memberPhotoQuerySchema,
  memberUserParamsSchema,
  PHOTO_CONTENT_TYPE_VALUES,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const memberPhotoApi = defineApi({
  getMemberPhoto: {
    method: "get",
    path: "/v1/members/{user_id}/photo",
    params: memberUserParamsSchema,
    tag: "Members",
    summary: "A member's photo",
    description:
      "Any signed-in person of the same workspace. The photo the member's Google account gave when they last signed in with it, as Werft stored it: a browser is never sent to Google. Read the path from a member's `photo_url`, which changes when the photo does. Only the reader's own browser may keep it, and it asks again before each use (`Cache-Control: private, no-cache` with an `ETag`; 304 when it is unchanged). A member without a photo, an unknown person and a member of another workspace all answer the same 404.",
    auth: "session",
    query: memberPhotoQuerySchema,
    success: {
      status: 200,
      image: PHOTO_CONTENT_TYPE_VALUES,
      description: "The photo's bytes.",
    },
    errors: [400, 401, 403, 404, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
    },
  },
});
