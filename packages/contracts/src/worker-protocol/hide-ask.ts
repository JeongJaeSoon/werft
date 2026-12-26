import { z } from "zod";
import { userLocaleSchema } from "../access-control/auth.ts";

/**
 * What the engine tells a person who wants their conversation hidden: the
 * words to ask with, in this one language, and the console's button when the
 * console has a `page` of the conversation.
 */
export const hideAskSchema = z
  .object({ locale: userLocaleSchema, page: z.boolean() })
  .strict();
export type HideAsk = z.infer<typeof hideAskSchema>;
