import {
  sessionFileParamsSchema,
  TURN_FILE_MAX_BYTES,
  UPLOAD_KEPT_HOURS,
  UPLOAD_NAME_HEADER,
  uploadFileResponseSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";

export const filesApi = defineApi({
  uploadFile: {
    method: "post",
    path: "/v1/files",
    tag: "Sessions",
    summary: "Upload one file to send with a message",
    description: `Keeps one file for the signed-in person's next message, which takes it by \`id\` in \`file_ids\`. The body is the file's bytes, ${TURN_FILE_MAX_BYTES / (1024 * 1024)} MB at most, received within 10 minutes. Nobody can read it until a message of theirs takes it, and then only the session that message goes to. One no message took within ${UPLOAD_KEPT_HOURS} hours is deleted. Sending the same file again keeps another.`,
    scope: "write",
    auth: "session",
    idempotent: false,
    upload: true,
    success: {
      status: 201,
      schema: named("UploadFileResponse", uploadFileResponseSchema),
      description: "The file as it is kept.",
      example: {
        id: "0b3f1c2d3e4f4a5b8c6d7e8f9a0b1c2d",
        name: "7월 매출.xlsx",
        bytes: 18432,
      },
    },
    errors: [400, 401, 413, 503],
    errorNotes: {
      BAD_REQUEST: `Here: \`${UPLOAD_NAME_HEADER}\` is missing or is not a percent-encoded name.`,
    },
  },
  downloadSessionFile: {
    method: "get",
    path: "/v1/sessions/{id}/files/{file_id}",
    params: sessionFileParamsSchema,
    tag: "Sessions",
    summary: "Download a file sent with a message, or handed over by the agent",
    description:
      "Streams one file that a turn of the session lists in `files` or, with the state `ready`, in `sent_files`. Whoever may read the session may download it. The answer is always a download, whatever the file is: `application/octet-stream` with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`. A handed-over file is as it was when its turn ended, though the agent changed it since. If the store fails midway the transfer ends early, so check the length of what arrived.",
    scope: "read",
    success: {
      status: 200,
      download: true,
      description: "The file's bytes.",
    },
    errors: [401, 404, 503],
    errorNotes: {
      NOT_FOUND: "Also when no turn of the session lists the file.",
    },
  },
});
