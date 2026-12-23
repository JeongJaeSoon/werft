import { z } from "zod";
import {
  privateChannelsPendingSchema,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import { FROZEN_SESSION_LIST_LIMIT } from "./frozen-sessions.ts";

export const departedRequesterSessionSchema = z
  .object({
    session_id: sessionIdSchema,
    created_at: timestampSchema,
    departed_user: z
      .object({ id: userIdSchema, display_name: z.string() })
      .strict()
      .meta({ description: "The person who asked for the session." }),
  })
  .strict();

export const listDepartedRequesterSessionsResponseSchema = z
  .object({
    items: z
      .array(departedRequesterSessionSchema)
      .max(FROZEN_SESSION_LIST_LIMIT),
    total: z
      .number()
      .int()
      .nonnegative()
      .meta({
        description: `Every such session the caller may read; \`items\` holds the newest ${FROZEN_SESSION_LIST_LIMIT}.`,
      }),
    private_channels_pending: privateChannelsPendingSchema,
  })
  .strict();

export type ListDepartedRequesterSessionsResponse = z.infer<
  typeof listDepartedRequesterSessionsResponseSchema
>;
