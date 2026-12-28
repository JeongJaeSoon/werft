import { z } from "zod";
import {
  clientMessageIdSchema,
  conversationInputIdSchema,
  conversationTopicIdSchema,
} from "../domain/conversation.ts";
import {
  FILE_IDS_DESCRIPTION,
  messageFileIdsSchema,
} from "../domain/message-files-input.ts";
import { agentIdSchema } from "../shared/ids.ts";
import { CONVERSATION_TURN_TEXT_MAX } from "../worker-protocol/conversation-turn.ts";
import { storesAsSent } from "./direct-message-writes.ts";

// What a client sends of a DM message. Apart from direct-message-writes.ts so
// a browser that only reads answers does not download these.

export const postDmMessageRequestSchema = z
  .object({
    /** Null opens a new topic. */
    topic_id: conversationTopicIdSchema.nullable(),
    client_message_id: clientMessageIdSchema,
    /** Blank only with files, whose names count toward its length. */
    body: z.string().max(CONVERSATION_TURN_TEXT_MAX).refine(storesAsSent),
    file_ids: messageFileIdsSchema
      .optional()
      .meta({ description: FILE_IDS_DESCRIPTION }),
  })
  .strict()
  .refine(({ body, file_ids }) => body !== "" || (file_ids?.length ?? 0) > 0, {
    message: "Message is blank",
    path: ["body"],
  });

export const dmMessageParamsSchema = z.object({
  id: agentIdSchema,
  message_id: conversationInputIdSchema,
});

export type PostDmMessageRequest = z.infer<typeof postDmMessageRequestSchema>;
