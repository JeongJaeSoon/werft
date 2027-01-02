import {
  cleanBody,
  withAgentLine,
  withoutAgentLine,
} from "../../action/index.ts";
import {
  type GitHubConversationReadGate,
  type GitHubGate,
  type GitHubMentionGate,
  GitHubUnavailableError,
  type GitHubWork,
} from "../ports/github-gate.ts";
import type { GitHubMentionApi } from "../ports/github-mention-api.ts";
import type {
  GitHubMention,
  GitHubMentionStore,
} from "../ports/github-mention-store.ts";
import { answerMarker } from "./mention-calls.ts";

export type MentionPostDeps = {
  store: Pick<GitHubMentionStore, "appOf" | "callable">;
  gate: GitHubMentionGate &
    Pick<GitHubGate, "grant"> &
    Pick<GitHubConversationReadGate, "conversationRepositories">;
  /** The line an agent's text opens with. `sessionId`: one its reader sees. */
  lineOf(at: {
    workspaceId: string;
    agentId: string;
    repositoryId: string;
    sessionId: string | null;
  }): Promise<string>;
  /** Whether the writer of the comment may open the session. */
  opens(mention: GitHubMention, sessionId: string): Promise<boolean>;
  redact(line: string): string;
};

/** What one mention is worked on with. */
export type MentionWork = {
  mention: GitHubMention;
  api: GitHubMentionApi;
  repository: string;
  slug: string;
};

type Answering = {
  /** Whose line it opens with; null for the platform's own words. */
  agentId: string | null;
  /** That does the work: its line links to it where the writer may open it. */
  sessionId: string | null;
  /** Tells a later answer to the same comment from the first. */
  key?: string;
};

/** The session a text is written for, and who the receipts name. */
type TurnOf = Pick<GitHubWork, "sessionId" | "actor" | "requestId">;

/** How the answer of the turn `key` names goes there. */
export const mentionAnswering = (
  { agentId, sessionId }: GitHubMention,
  key: number,
): Answering => ({
  agentId,
  sessionId,
  key: `:${key}`,
});

/** The one place an answer to a comment that called an agent goes. */
export function createMentionPosts(deps: MentionPostDeps) {
  const { store, gate } = deps;

  /** The API and names to work on it with; null where none is to be had. */
  async function workOn(
    mention: GitHubMention,
    /** What is written is of a turn there: as any comment of the session is. */
    turnOf?: TurnOf,
  ): Promise<MentionWork | null> {
    const { repositoryId } = mention;
    const work = await gate.mentionWork(mention, async () => {
      if (turnOf !== undefined) {
        const purpose = "pull_request";
        if ((await gate.grant({ ...turnOf, purpose, repositoryId })) === null) {
          throw new GitHubUnavailableError("The repository is not on GitHub");
        }
      }
      const [callable] = await store.callable(mention.workspaceId);
      if (callable === undefined) {
        throw new Error("the workspace is stopped, or has no agent left");
      }
    });
    const app = work && (await store.appOf(work.connectionId));
    if (work === null || app?.workspaceId !== mention.workspaceId) return null;
    const { api, repo } = work;
    return {
      mention,
      api,
      repository: `${repo.owner}/${repo.name}`,
      slug: app.slug,
    };
  }

  /** The comment that answers it under `key` already; null when none does. */
  async function standing(
    { mention, api }: MentionWork,
    key: string,
  ): Promise<number | null> {
    const { words } = await api.listNewestWords(
      mention.source === "line" ? "line" : "comment",
      mention.number,
    );
    const marker = answerMarker(mention.id, key);
    const found = words.find(
      (one) => one.byThisApp && one.body.includes(marker),
    );
    return found?.id ?? null;
  }

  /** Posts one text; posted before, it is that comment again. */
  async function post(
    work: MentionWork,
    text: string,
    { agentId, sessionId, key = "" }: Answering,
  ): Promise<number> {
    const { mention, api } = work;
    const { workspaceId, repositoryId, number, source, commentId } = mention;
    const line =
      agentId === null
        ? ""
        : await deps.lineOf({
            workspaceId,
            repositoryId,
            agentId,
            sessionId:
              sessionId !== null && (await deps.opens(mention, sessionId))
                ? sessionId
                : null,
          });
    const marker = answerMarker(mention.id, key);
    const body = withAgentLine(
      line,
      cleanBody(
        withoutAgentLine(text),
        api.maxBodyLength - withAgentLine(line, " ").length - marker.length - 2,
        deps.redact,
      ),
    );
    if (source !== "line") {
      return (await api.upsertComment(number, marker, body)).id;
    }
    const posted = await standing(work, key);
    if (posted !== null) return posted;
    const asked = await api.readWords("line", { number, id: commentId });
    return (
      await api.replyToReviewComment(
        number,
        asked?.replyTo ?? commentId,
        `${body}\n\n${marker}`,
      )
    ).id;
  }

  return { workOn, standing, post };
}
