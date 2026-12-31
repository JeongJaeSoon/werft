import { z } from "zod";
import { clientMessageIdSchema } from "../domain/conversation.ts";
import {
  FILE_IDS_DESCRIPTION,
  messageFileIdsSchema,
} from "../domain/message-files-input.ts";
import { paginationQuerySchema } from "../shared/ids.ts";
import { CONVERSATION_TURN_TEXT_MAX } from "../worker-protocol/conversation-turn.ts";
import { storesAsSent } from "./direct-message-writes.ts";
import { DM_THREAD_GROUP_VALUES } from "./dm-talk.ts";

// What a client sends of a team's talk, apart from what it reads as a DM's is.

export const readTeamTalkQuerySchema = paginationQuerySchema;

export const listTeamThreadsQuerySchema = paginationQuerySchema.extend({
  group: z
    .enum(DM_THREAD_GROUP_VALUES)
    .optional()
    .meta({ description: "This group alone." }),
});

export const postTeamTalkMessageRequestSchema = z
  .object({
    client_message_id: clientMessageIdSchema,
    body: z.string().max(CONVERSATION_TURN_TEXT_MAX).refine(storesAsSent).meta({
      description:
        "Blank only with files, whose names count toward its length.",
    }),
    file_ids: messageFileIdsSchema
      .optional()
      .meta({ description: FILE_IDS_DESCRIPTION }),
  })
  .strict()
  .refine(({ body, file_ids }) => body !== "" || (file_ids?.length ?? 0) > 0, {
    message: "Message is blank",
    path: ["body"],
  });

export type ReadTeamTalkQuery = z.infer<typeof readTeamTalkQuerySchema>;
export type ListTeamThreadsQuery = z.infer<typeof listTeamThreadsQuerySchema>;
export type PostTeamTalkMessageRequest = z.infer<
  typeof postTeamTalkMessageRequestSchema
>;
