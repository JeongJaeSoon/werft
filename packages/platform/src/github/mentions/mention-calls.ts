import type {
  GitHubMentionApi,
  GitHubWords,
} from "../ports/github-mention-api.ts";
import type {
  GitHubMentionStore,
  MentionItem,
} from "../ports/github-mention-store.ts";
import { callsApp } from "./mention-text.ts";

// Which text on GitHub is for an agent, and whose words it is.

/**
 * The hidden line of a comment the platform wrote, for a session or in answer
 * to a mention. No text it posts can hold one of its own.
 */
const WRITTEN_FOR = /<!-- werft:(mention:)?([0-9a-f-]{36})[: ]/;

/** The hidden line of an answer; `key` tells one of several from the first. */
export const answerMarker = (mentionId: string, key: string) =>
  `<!-- werft:mention:${mentionId}${key} -->`;

/**
 * The agent a comment on a line answers: whose comment stands last before it
 * in its thread. Null for one that answers a person, or anyone else's app.
 */
export async function agentAnswered(
  deps: {
    api: Pick<GitHubMentionApi, "listNewestWords">;
    store: Pick<GitHubMentionStore, "agentOfAnswer">;
  },
  item: MentionItem,
  words: GitHubWords,
): Promise<string | null> {
  const { replyTo } = words;
  if (words.source !== "line" || replyTo === null) return null;
  const read = await deps.api.listNewestWords("line", item.number);
  const before = read.words
    .filter(
      (one) =>
        one.id < words.id && (one.id === replyTo || one.replyTo === replyTo),
    )
    .sort((one, other) => one.id - other.id)
    .at(-1);
  if (before?.byThisApp !== true) return null;
  const [, mention, id] = WRITTEN_FOR.exec(before.body) ?? [];
  if (id === undefined) return null;
  return await deps.store.agentOfAnswer(
    item.workspaceId,
    mention === undefined ? { sessionId: id } : { mentionId: id },
  );
}

type CallDeps = {
  api: Pick<GitHubMentionApi, "listNewestWords">;
  store: Pick<
    GitHubMentionStore,
    "agentOfAnswer" | "guests" | "writtenThrough"
  >;
};

/**
 * Whether the text is a person's call: it names the App, or answers an agent
 * called there as a guest, whose session hears of nothing else on the pull
 * request. One an agent wrote through a person's account is none, where
 * GitHub says which App it was written through.
 */
export async function isCall(
  deps: CallDeps,
  item: MentionItem,
  words: GitHubWords,
  slug: string,
): Promise<boolean> {
  if (words.author === null || words.byThisApp) return false;
  if (!callsApp(words.body, slug) && !(await answersGuest(deps, item, words))) {
    return false;
  }
  const { viaApp } = words;
  return (
    viaApp === null ||
    !(await deps.store.writtenThrough(item.workspaceId, viaApp))
  );
}

async function answersGuest(
  deps: CallDeps,
  item: MentionItem,
  words: GitHubWords,
): Promise<boolean> {
  if (words.source !== "line" || words.replyTo === null) return false;
  const guests = await deps.store.guests(item);
  if (guests.length === 0) return false;
  const answered = await agentAnswered(deps, item, words);
  return guests.some(({ agentId }) => agentId === answered);
}

/**
 * Whose words a text that may have been edited is. Someone else who may edit
 * it could have the writer ask for anything: `other`, too, when GitHub shows
 * not every edit. `at`: when the writer last had a hand in it.
 */
export async function writtenBy(
  api: Pick<GitHubMentionApi, "listItemEdits">,
  words: GitHubWords,
): Promise<{ by: "writer"; at: Date } | { by: "other" }> {
  const { author, nodeId, createdAt, updatedAt } = words;
  // An item changes with every comment and label on it.
  if (words.source !== "item" && +updatedAt === +createdAt) {
    return { by: "writer", at: createdAt };
  }
  const { texts } = await api.listItemEdits(words.number, [nodeId]);
  const own = texts.find(({ id }) => id === nodeId);
  if (own === undefined || own.total > own.latest.length) {
    return { by: "other" };
  }
  if (own.latest.some(({ editor }) => editor?.login !== author?.login)) {
    return { by: "other" };
  }
  return {
    by: "writer",
    at: new Date(Math.max(+createdAt, ...own.latest.map(({ at }) => +at))),
  };
}
