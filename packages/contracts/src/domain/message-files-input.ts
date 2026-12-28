import { z } from "zod";
import {
  fitsMessage,
  MESSAGE_MAX_BYTES,
  MESSAGE_TOO_LARGE,
} from "../shared/message-text.ts";
import { MESSAGE_FILES_MAX, turnFileIdSchema } from "./turn-file-unread.ts";

// What a client sends of a message with files. Apart from message-files.ts so
// a browser that only reads answers does not download these.

/** The uploads a message takes, in the order they are shown. */
export const messageFileIdsSchema = z
  .array(turnFileIdSchema)
  .max(MESSAGE_FILES_MAX)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "Duplicate file",
  });

export const FILE_IDS_DESCRIPTION = `Up to ${MESSAGE_FILES_MAX} files by \`id\` from \`POST /v1/files\`, in the order shown. Each must be the sender's own upload in this workspace that no message took yet; otherwise 409 with \`details.reason_code\` \`file_unavailable\`. Their names become the message's last line.`;

/**
 * A client's message that may come with files. Whoever takes it refuses one
 * with neither text nor files (`saysSomething`).
 */
export const messageWithFilesInputSchema = z
  .string()
  .refine(fitsMessage, MESSAGE_TOO_LARGE)
  .meta({
    description: `At most ${MESSAGE_MAX_BYTES} bytes of UTF-8, the names of its files counted. Not whitespace alone unless \`file_ids\` names a file.`,
  });
export const saysSomething = (body: {
  message: string;
  file_ids?: readonly string[] | undefined;
}): boolean => body.message.trim() !== "" || (body.file_ids?.length ?? 0) > 0;
export const MESSAGE_BLANK = {
  message: "Message is blank",
  path: ["message"],
  // Named beside the faults of other fields, as a field's own fault is.
  when: ({ value }: { value: unknown }) =>
    typeof (value as { message?: unknown })?.message === "string",
};
