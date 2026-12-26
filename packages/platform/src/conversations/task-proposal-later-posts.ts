import { dataBlock } from "../data-block.ts";
import {
  SOURCE_SET_LIMIT,
  type SourceSet,
  type StoredSourceSet,
  sourceSetOf,
} from "./source-sets.ts";

/** What a person said in a proposal's thread after its card. */
export type LaterPost = { ts: string; slackUserId: string; text: string };

/**
 * What people said in the thread since the card, oldest first, by the rule a
 * turn's thread read goes by. `external_shared`: another organization shares
 * the channel, so nothing of it is read; `unread`: Slack did not say.
 */
export type LaterPosts =
  | { outcome: "read"; posts: LaterPost[] }
  | { outcome: "external_shared" | "unread" };

/** What the task's first turn says before what people said since the card. */
export const LATER_POSTS_LABEL =
  "What people said in the thread after this was offered, oldest first, each under who said it. Go by the later words wherever they differ from the task above or from earlier ones. Some may be about something else:";

/** What stands there for the posts left out for their length. */
export const laterPostsLeftOut = (count: number) =>
  `(The first ${count} of these are left out for their length.)`;

/** The posts as the task's first turn has them, under the label. */
export function laterPostsBlock(
  posts: readonly LaterPost[],
  leftOut: number,
  starter: string,
): string {
  return [
    LATER_POSTS_LABEL,
    ...(leftOut === 0 ? [] : [laterPostsLeftOut(leftOut)]),
    ...posts.map(
      ({ slackUserId, text }) =>
        `<@${slackUserId}>${slackUserId === starter ? ", who started this" : ""}:\n${dataBlock(text)}`,
    ),
  ].join("\n");
}

/** How many posts a proposal's sources have room for beside their own. */
export function sourceRoom(sources: StoredSourceSet | null): number {
  const { direct, inherited }: SourceSet = sourceSetOf(sources);
  return Math.max(0, SOURCE_SET_LIMIT - direct.length - inherited.length);
}
