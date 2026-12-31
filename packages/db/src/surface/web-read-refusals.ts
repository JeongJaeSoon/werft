import type { Database } from "../queries.ts";
import { keepWebReadRefusal as keepRefusalWith } from "../sessions/index.ts";
import { slackSessionThreadNotices } from "./model-cut-notices.ts";

/** Keeps a web read refused to the assistant, told as its session's others are. */
export const keepWebReadRefusal = (
  db: Database,
  refusal: Parameters<typeof keepRefusalWith>[1],
  logger?: Parameters<typeof keepRefusalWith>[3],
) => keepRefusalWith(db, refusal, slackSessionThreadNotices, logger);
