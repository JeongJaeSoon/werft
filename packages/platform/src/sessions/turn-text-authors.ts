import { SLACK_USER_KIND_VALUES } from "@werft-ai/contracts";
import { z } from "zod";

const id = z.string().min(1);

/**
 * What an author was to the workspace when a turn took their post in:
 * `unknown` when Slack did not say, or nobody knows who wrote it;
 * `unrecorded` for a post an image that kept no authors read.
 */
const standing = z.enum([...SLACK_USER_KIND_VALUES, "unknown", "unrecorded"]);

const textAuthorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("slack_user"), team_id: id, id, standing }),
  z.object({
    kind: z.literal("bot"),
    team_id: id,
    id: id.nullable(),
    standing,
  }),
  // A Werft agent of the workspace, whose own words are nobody's request.
  z.object({ kind: z.literal("agent"), id }),
  // Who wrote a web input: their account says what they are.
  z.object({ kind: z.literal("user"), id }),
  z.object({
    kind: z.literal("unknown"),
    standing: z.enum(["unknown", "unrecorded"]),
  }),
]);

/**
 * One who wrote something a turn was given beside its requester's own input
 * (`turns.text_authors`), each once.
 */
export type TextAuthor = z.infer<typeof textAuthorSchema>;

export const UNKNOWN_AUTHOR: TextAuthor = {
  kind: "unknown",
  standing: "unknown",
};
export const UNRECORDED_AUTHOR: TextAuthor = {
  kind: "unknown",
  standing: "unrecorded",
};

/**
 * Someone of the workspace, for posts read only once Slack had said so of
 * each writer, and kept nowhere since: a search's, or one deleted.
 */
export const unnamedInsideAuthor = (teamId: string): TextAuthor => ({
  kind: "bot",
  team_id: teamId,
  id: null,
  standing: "member",
});

const textAuthorsSchema = z.array(textAuthorSchema);

/** The column read back: one unknown author for a value of no shape this reads. */
export function textAuthorsOf(stored: unknown): TextAuthor[] {
  const parsed = textAuthorsSchema.safeParse(stored);
  return parsed.success ? parsed.data : [UNKNOWN_AUTHOR];
}
