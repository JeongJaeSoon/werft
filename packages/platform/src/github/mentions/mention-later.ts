import { createHash } from "node:crypto";
import type { GitHubWords } from "../ports/github-mention-api.ts";
import type {
  GitHubMention,
  GitHubMentionStore,
  NamedAgent,
} from "../ports/github-mention-store.ts";
import { agentAnswered, isCall, writtenBy } from "./mention-calls.ts";
import type { WritersThere } from "./mention-material.ts";
import type { MentionWork } from "./mention-posts.ts";
import { asksToStop, namedAgent } from "./mention-text.ts";

const isAfter = (one: GitHubWords, { calledAt, commentId }: GitHubMention) =>
  one.createdAt > calledAt ||
  // GitHub's times are whole seconds.
  (+one.createdAt === +calledAt && one.id > commentId);

/**
 * Which comments these are, as one short text. By their ids: GitHub's times
 * are whole seconds, and its clock is not ours.
 */
export const heardOf = (said: readonly GitHubWords[]): string =>
  createHash("sha256")
    .update(said.map(({ nodeId }) => nodeId).join("\n"))
    .digest("hex");

/** What was written on an issue or pull request after a comment called there. */
export function createMentionLater({
  store,
}: {
  store: Pick<
    GitHubMentionStore,
    "agentOfAnswer" | "guests" | "writtenThrough"
  >;
}) {
  return {
    /** By people who may write to the repository, oldest first. */
    async saidAfter(
      { mention, api }: MentionWork,
      { onPullRequest }: Pick<GitHubWords, "onPullRequest">,
      writers: WritersThere,
    ): Promise<GitHubWords[]> {
      const lists = await Promise.all([
        api.listNewestWords("comment", mention.number),
        ...(onPullRequest ? [api.listNewestWords("line", mention.number)] : []),
      ]);
      const after = lists
        .flatMap(({ words }) => words)
        .filter((one) => !one.byThisApp && isAfter(one, mention))
        .sort((one, other) => +one.createdAt - +other.createdAt);
      const said: GitHubWords[] = [];
      for (const one of after) {
        if (!(await writers(one.author))) continue;
        const { viaApp } = one;
        const byAgent =
          viaApp !== null &&
          (await store.writtenThrough(mention.workspaceId, viaApp));
        if (!byAgent) said.push(one);
      }
      return said;
    },

    /** Whether one of those stops the agent; with null, whichever it is. */
    async callsOff(
      { mention, api, slug }: MentionWork,
      later: readonly GitHubWords[],
      agents: readonly NamedAgent[],
      agent: NamedAgent | null,
    ): Promise<boolean> {
      for (const one of later) {
        const says = namedAgent(one.body, slug, agents);
        if (says.is !== "agent" && says.is !== "none") continue;
        if (!asksToStop(says.rest)) continue;
        if (!(await isCall({ api, store }, mention, one, slug))) continue;
        const meant =
          says.is === "agent"
            ? says.agent.id
            : await agentAnswered({ api, store }, mention, one);
        if (meant !== null && meant !== agent?.id) continue;
        if ((await writtenBy(api, one)).by === "writer") return true;
      }
      return false;
    },
  };
}
