import { type Polling, startPolling } from "../../polling.ts";
import {
  GitHubCallError,
  type GitHubConversationReadGate,
  GitHubGateError,
  type GitHubMentionGate,
  GitHubUnavailableError,
} from "../ports/github-gate.ts";
import {
  GITHUB_WORDS_SOURCES,
  type GitHubMentionApi,
  type GitHubWords,
  type GitHubWordsSource,
} from "../ports/github-mention-api.ts";
import type {
  GitHubMentionStore,
  MentionCall,
  MentionItem,
  MentionReading,
  NamedAgent,
} from "../ports/github-mention-store.ts";
import { isCall, writtenBy } from "./mention-calls.ts";

/** How often a repository is looked at with no webhook to tell of it. */
export const MENTION_READ_EVERY_MS = 60_000;
/** The same where GitHub's webhook tells of what is written. */
export const MENTION_CHECK_EVERY_MS = 10 * 60_000;
const PASS_EVERY_MS = 5_000;
const PLACES_EVERY_MS = 60_000;
const READS_AT_ONCE = 5;
/** A change GitHub lists late is still among the ones read next time. */
const READ_AGAIN_FROM_MS = 30_000;
/** Read later than this after it was called on, a head may be another one. */
const HEAD_KNOWN_FOR_MS = 60_000;

type Gate = GitHubMentionGate &
  Pick<GitHubConversationReadGate, "conversationRepositories">;
type Logger = {
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

/**
 * Whether the list of repositories was read, and this one, or each, with it:
 * until then one that is not there may be there all the same.
 */
export type RepositoriesKnown = (repositoryId?: string) => boolean;

/** Which failure it was, for the server's log: never what was said. */
export const failureOf = (error: unknown) => ({
  error: error instanceof Error ? error.name : "error",
  ...(error instanceof GitHubCallError
    ? { what: error.what, status: error.status }
    : {}),
});

/**
 * The agents that may work on each repository of a workspace now. `whole`:
 * none is missing for what could not be told just then.
 */
export async function agentsByRepository(
  gate: Pick<GitHubConversationReadGate, "conversationRepositories">,
  workspaceId: string,
  agents: readonly NamedAgent[],
): Promise<{ by: Map<string, NamedAgent[]>; whole: boolean }> {
  const by = new Map<string, NamedAgent[]>();
  let whole = true;
  for (const agent of agents) {
    const { repositories } = await gate
      .conversationRepositories({ workspaceId, agentId: agent.id })
      .catch((error: unknown) => {
        if (error instanceof GitHubUnavailableError) whole = false;
        else if (!(error instanceof GitHubGateError)) throw error;
        return { repositories: [] };
      });
    for (const { id } of repositories) {
      by.set(id, [...(by.get(id) ?? []), agent]);
    }
  }
  return { by, whole };
}

/**
 * Finds the texts that call the App in the repositories agents work on. A
 * webhook only has one read sooner: what is taken in is what GitHub answers
 * here, so both see the same text and neither takes what the other did.
 */
export function createMentionReads(deps: {
  store: GitHubMentionStore;
  gate: Gate;
  repositoriesKnown: RepositoriesKnown;
  /** Something was taken in, to be worked on now. */
  found(): void;
  logger: Logger;
  now?: () => Date;
}) {
  const { store, gate, logger } = deps;
  const now = deps.now ?? (() => new Date());
  let placesAt = 0;
  /** Old texts found not to be calls, by when each was changed last. */
  const passedOver = new Map<string, number>();

  async function follow(): Promise<void> {
    const places: { workspaceId: string; repositoryId: string }[] = [];
    // Asked first: what is read meanwhile is only more.
    let all = deps.repositoriesKnown();
    for (const { workspaceId, agents } of await store.callable()) {
      const { by, whole } = await agentsByRepository(gate, workspaceId, agents);
      all &&= whole;
      for (const repositoryId of by.keys()) {
        places.push({ workspaceId, repositoryId });
      }
    }
    await store.follow(places, all);
  }

  /**
   * When the text called the App: as it was written, or as its writer edited
   * it last. Null for an old one that called nobody since it is read.
   */
  async function calledAt(
    api: GitHubMentionApi,
    words: GitHubWords,
    startedAt: Date,
  ): Promise<Date | null> {
    const isNew = words.createdAt >= startedAt;
    if (!isNew && passedOver.get(words.nodeId) === +words.updatedAt) {
      return null;
    }
    const written = await writtenBy(api, words);
    if (written.by === "writer" && written.at >= startedAt) return written.at;
    if (isNew) return words.createdAt;
    if (passedOver.size >= 10_000) passedOver.clear();
    passedOver.set(words.nodeId, +words.updatedAt);
    return null;
  }

  /** What it was written on: the head where nothing can have come since. */
  async function calledOn(
    api: GitHubMentionApi,
    { onPullRequest, number }: GitHubWords,
    at: Date,
  ): Promise<MentionCall> {
    // Not known, a merge is asked for again: no reason to lose the call.
    const read = onPullRequest
      ? await api.getPullRequest(number).catch(() => null)
      : null;
    const { headSha = null, base = null } = read?.pullRequest ?? {};
    const lately = now().getTime() - +at <= HEAD_KNOWN_FOR_MS;
    return { at, headSha: lately ? headSha : null, base };
  }

  async function readList(
    source: GitHubWordsSource,
    reading: MentionReading,
    api: GitHubMentionApi,
    slug: string,
  ): Promise<{ since: Date; taken: number }> {
    const { workspaceId, repositoryId, startedAt } = reading;
    const since = reading.since[source];
    let githubRepositoryId: number | undefined;
    let last = since;
    let taken = 0;
    for (let page = 1; ; page += 1) {
      const { words: listed, more } = await api.listChangedWords(
        source,
        since,
        page,
      );
      for (const words of listed) {
        const { author, updatedAt, number } = words;
        if (updatedAt > last) last = updatedAt;
        if (author === null || words.byThisApp || author.isBot) continue;
        githubRepositoryId ??= (await api.getRepository()).id;
        const item: MentionItem = {
          workspaceId,
          repositoryId,
          githubRepositoryId,
          number,
        };
        if (!(await isCall({ api, store }, item, words, slug))) continue;
        const at = await calledAt(api, words, startedAt);
        if (at === null) continue;
        const place = { ...item, source, commentId: words.id };
        const call = await calledOn(api, words, at);
        if (await store.take(place, author, call)) taken += 1;
      }
      if (!more) break;
    }
    return {
      since: new Date(Math.max(+since, +last - READ_AGAIN_FROM_MS)),
      taken,
    };
  }

  async function readOne(reading: MentionReading): Promise<void> {
    const at = now().getTime();
    const later = (ms: number) => new Date(at + ms);
    try {
      const work = await gate.mentionWork(reading, async () => {});
      if (work === null && !deps.repositoriesKnown(reading.repositoryId)) {
        throw new GitHubUnavailableError("the repositories are not read yet");
      }
      const app = work && (await store.appOf(work.connectionId));
      // One App in two workspaces would have two agents answer one comment.
      if (work === null || app?.workspaceId !== reading.workspaceId) {
        await store.readDone(reading, later(MENTION_CHECK_EVERY_MS));
        return;
      }
      const since = { ...reading.since };
      let taken = 0;
      for (const source of GITHUB_WORDS_SOURCES) {
        const read = await readList(source, reading, work.api, app.slug);
        since[source] = read.since;
        taken += read.taken;
      }
      await store.readDone(
        reading,
        later(
          reading.signalled ? MENTION_CHECK_EVERY_MS : MENTION_READ_EVERY_MS,
        ),
        { since, slug: app.slug },
      );
      if (taken > 0) deps.found();
    } catch (error) {
      const retryAt = error instanceof GitHubCallError ? error.retryAt : null;
      await store.readDone(
        reading,
        new Date(Math.max(+later(MENTION_READ_EVERY_MS), +(retryAt ?? 0))),
      );
      logger.warn("Comments that call an agent were not read", {
        workspace_id: reading.workspaceId,
        repository_id: reading.repositoryId,
        ...failureOf(error),
      });
    }
  }

  async function runOnce(stopped: () => boolean = () => false): Promise<void> {
    if (now().getTime() - placesAt >= PLACES_EVERY_MS) {
      await follow();
      placesAt = now().getTime();
    }
    while (!stopped()) {
      const due = await store.readsDue(READS_AT_ONCE);
      if (due.length === 0) return;
      await Promise.all(due.map(readOne));
    }
  }

  return {
    runOnce,
    start: (): Polling & { wake(): void } =>
      startPolling(PASS_EVERY_MS, runOnce, (error) =>
        logger.warn("The pass over comments that call an agent failed", {
          error: String(error),
        }),
      ),
  };
}
