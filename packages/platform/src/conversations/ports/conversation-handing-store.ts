import type { ConversationTurnId } from "@werft-ai/contracts";
import type { HandingTurn } from "../../handoffs/index.ts";
import type {
  AskedPost,
  HandoffAsker,
} from "../../handoffs/ports/handoff-store.ts";
import type { TextAuthor } from "../../sessions/index.ts";
import type { StoredSourceSet } from "../source-sets.ts";
import type { AuthorStanding } from "../text-authors.ts";

/** A conversation's turn as one that hands work on, from the server's rows. */
export type ConversationHandingTurn = Pick<
  HandingTurn,
  "assistantTalk" | "begunByPerson" | "personLinked" | "wokenBy" | "place"
> & {
  /** The person whose request it carries out; null for none of an account. */
  asker: HandoffAsker | null;
  /** Their post that asked; null on the web, and where no person's post did. */
  sourceTs: string | null;
  /** What they asked there, a post each; null where it is not kept. */
  askedPosts: AskedPost[] | null;
  /** When a person last wrote in the thread. */
  personWroteAt: Date;
  /** The turns before it that were given the same input, and decided nothing. */
  earlierTurnIds: string[];
  shareScope: "private" | "private_channel" | null;
  /** What it read, the post that asked with it. */
  sources: StoredSourceSet | null;
  /** Who wrote what the agents whose answers woke it had read. */
  toldAuthors: TextAuthor[];
};

export interface ConversationHandingStore {
  /** Null once the turn is gone. */
  handingTurn(
    turnId: ConversationTurnId,
  ): Promise<ConversationHandingTurn | null>;
  /** Who wrote the posts of a set, by what Slack said of them just now. */
  textAuthors(input: {
    workspaceId: string;
    sources: StoredSourceSet | null;
    standings: readonly AuthorStanding[];
  }): Promise<TextAuthor[]>;
}
