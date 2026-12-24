import { z } from "zod";
import {
  agentIdSchema,
  paginationQuerySchema,
  sessionIdSchema,
} from "../shared/ids.ts";
import { waitIdSchema } from "./wait-words.ts";

// Apart from the responses, which ship in the client bundle.

/** Which a list holds: those still open, or those ended. */
export const WATCH_LIST_STATE_VALUES = ["open", "ended"] as const;
export type WatchListState = (typeof WATCH_LIST_STATE_VALUES)[number];

export const listWatchesQuerySchema = paginationQuerySchema
  .extend({
    agent_id: agentIdSchema
      .optional()
      .describe(
        "One agent's. Without it or `session_id`, those the caller asked for, whichever the agent.",
      ),
    session_id: sessionIdSchema
      .optional()
      .describe("One session's. Not together with `agent_id`."),
    state: z.enum(WATCH_LIST_STATE_VALUES).default("open"),
  })
  .refine(
    (query) => query.agent_id === undefined || query.session_id === undefined,
    { path: ["session_id"], message: "Give agent_id or session_id, not both" },
  );
export type ListWatchesQuery = z.infer<typeof listWatchesQuerySchema>;

export const waitParamsSchema = z.object({ wait_id: waitIdSchema });
