import { messageFileSchema } from "../domain/message-files.ts";
import { turnFileIdSchema } from "../domain/turn-file-unread.ts";
import { sessionIdParamsSchema } from "../shared/index.ts";

/** A file kept for a message to take by its id. */
export const uploadFileResponseSchema = messageFileSchema;

export const sessionFileParamsSchema = sessionIdParamsSchema.extend({
  /** A turn's `files` or `sent_files` entry. */
  file_id: turnFileIdSchema,
});
