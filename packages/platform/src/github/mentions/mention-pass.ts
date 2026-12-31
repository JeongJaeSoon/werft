import type { UserLocale } from "@werft-ai/contracts";
import {
  cleanBody,
  type WrittenTextCheck,
  withAgentLine,
  withoutAgentLine,
} from "../../action/index.ts";
import type { BudgetRoot } from "../../limits/index.ts";
import { type Polling, startPolling } from "../../polling.ts";
import {
  GitHubCallError,
  type GitHubConversationReadGate,
  type GitHubMentionGate,
} from "../ports/github-gate.ts";
import type {
  GitHubMentionApi,
  GitHubWords,
} from "../ports/github-mention-api.ts";
import type {
  GitHubMention,
  GitHubMentionOutcome,
  GitHubMentionStore,
  LinkedWriter,
  MentionHolder,
  MentionReasonTold,
  MentionRole,
  NamedAgent,
} from "../ports/github-mention-store.ts";
import {
  agentAnswered,
  answerMarker,
  isCall,
  writtenBy,
} from "./mention-calls.ts";
import type { judgeMention, MentionDecision } from "./mention-decision.ts";
import {
  mentionMaterial,
  type WritersThere,
  writersOf,
} from "./mention-material.ts";
import { agentsByRepository } from "./mention-read.ts";
import { type MentionReply, mentionReply } from "./mention-replies.ts";
import {
  asksToStop,
  localeOf,
  namedAgent,
  visibleText,
} from "./mention-text.ts";
import { mentionTurnText } from "./mention-turn-text.ts";

const PASS_EVERY_MS = 2_000;
const AT_ONCE = 5;
/** How soon one that waits for its session, or for a turn, is looked at. */
const BUSY_AGAIN_MS = 10_000;
const TURN_AGAIN_MS = 4_000;
const WAITS_AGAIN_MS = 30_000;
const FAILED_AGAIN_MS = 15_000;
/** Past this many failures in a row the writer is told. */
const FAILURES_TOLD = 8;

/** What came of starting the session a comment asks for. */
export type MentionStart =
  | { outcome: "started"; sessionId: string }
  /** The writer may not have the agent work, as the session's start judged. */
  | { outcome: "not_permitted" }
  /** The agent's budget, its model or a pause keeps it from working. */
  | { outcome: "cannot_work" }
  | { outcome: "failed" }
  | { outcome: "later" };

export type MentionPassDeps = {
  store: GitHubMentionStore;
  gate: GitHubMentionGate &
    Pick<GitHubConversationReadGate, "conversationRepositories">;
  judge(
    input: Parameters<typeof judgeMention>[1],
  ): ReturnType<typeof judgeMention>;
  /** Whose budget a session's work, and so an answer about it, is spent from. */
  rootOf(sessionId: string): Promise<BudgetRoot>;
  start(input: {
    mention: GitHubMention;
    agentId: string;
    writer: LinkedWriter;
    message: string;
    title: string;
    asksChange: boolean;
    /** The session that had it before: carried on where the writer sees it. */
    after: string | null;
  }): Promise<MentionStart>;
  /** Stops the session's work, as whoever asked for it first or the writer. */
  stop(input: {
    mention: GitHubMention;
    sessionId: string;
    writer: LinkedWriter | null;
  }): Promise<"stopped" | "nothing_running" | "not_permitted">;
  /** The line an agent's text opens with. `sessionId`: one its reader sees. */
  lineOf(at: {
    workspaceId: string;
    agentId: string;
    repositoryId: string;
    sessionId: string | null;
  }): Promise<string>;
  redact(line: string): string;
  checkText: WrittenTextCheck;
  logger: {
    info(message: string, fields?: Readonly<Record<string, unknown>>): void;
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
  now?: () => Date;
};

/** The writer, as Werft knows them, where they may have the agent work. */
type Asker =
  | { may: true; writer: LinkedWriter }
  | { may: false; reason: MentionReasonTold; writer: LinkedWriter | null };

/** What one mention is worked on with. */
type Work = {
  mention: GitHubMention;
  api: GitHubMentionApi;
  repository: string;
  slug: string;
};

/** One whose words were read and are the writer's own. */
type Read = Work & {
  words: GitHubWords;
  writers: WritersThere;
  locale: UserLocale;
};

type Chosen =
  | { is: "agent"; agent: NamedAgent; rest: string }
  | { is: "unknown" | "unclear" };

/**
 * Works on the comments that called an agent: who may ask, which agent it is
 * for, what is to be done with it, and the one answer where it was written.
 * Who may ask is settled before a model is asked anything. Each step can be
 * done over, so a replica that stops in the middle loses and repeats nothing.
 */
export function createMentionPass(deps: MentionPassDeps) {
  const { store, gate, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const soon = (ms: number) => new Date(now().getTime() + ms);

  /** Posts one text; posted before, it is that comment again. */
  async function post(
    { mention, api }: Work,
    text: string,
    { agentId, seenBy, key = "" }: Answering,
  ): Promise<number> {
    const { workspaceId, repositoryId, number, source, commentId } = mention;
    const line =
      agentId === null
        ? ""
        : await deps.lineOf({
            workspaceId,
            repositoryId,
            agentId,
            sessionId: seenBy,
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
    const { words } = await api.listNewestWords("line", number);
    const posted = words.find(
      (one) => one.byThisApp && one.body.includes(marker),
    );
    if (posted !== undefined) return posted.id;
    const asked = words.find(({ id }) => id === commentId);
    return (
      await api.replyToReviewComment(
        number,
        asked?.replyTo ?? commentId,
        `${body}\n\n${marker}`,
      )
    ).id;
  }

  /** Says one of the platform's own sentences, and is done with it. */
  async function tell(
    read: Pick<Read, keyof Work | "locale">,
    reply: MentionReply,
    outcome: GitHubMentionOutcome,
    agentId: string | null = null,
    names?: readonly string[],
  ): Promise<void> {
    const text = mentionReply(
      reply,
      read.locale,
      names && { slug: read.slug, names },
    );
    const answerId = await post(read, text, { agentId, seenBy: null });
    await store.settle(read.mention, outcome, { agentId, answerId });
  }

  /** Why nothing is done, said once on each issue or pull request. */
  async function refuse(read: Read, reason: MentionReasonTold, agent: string) {
    if (await store.toldBefore(read.mention, reason)) {
      return store.settle(read.mention, "told_before", { agentId: agent });
    }
    const answerId = await post(read, mentionReply(reason, read.locale), {
      // Which agent it would have been is not theirs to know.
      agentId: null,
      seenBy: null,
    });
    return store.settle(read.mention, reason, { agentId: agent, answerId });
  }

  async function askerOf(
    { workspaceId, authorId }: GitHubMention,
    agentId: string,
  ): Promise<Asker> {
    const writer = await store.linkedWriter(workspaceId, authorId);
    if (writer === null) return { may: false, reason: "not_linked", writer };
    const { userId } = writer;
    return (await store.mayUse({ workspaceId, agentId, userId }))
      ? { may: true, writer }
      : { may: false, reason: "no_agent_use", writer };
  }

  /**
   * Which agent the comment is for: the one it names, the one it answers, the
   * one that has the work, the one called there last, or the only one there.
   */
  async function choose(
    { mention, api, words, slug }: Read,
    agents: readonly NamedAgent[],
    holder: MentionHolder | null,
  ): Promise<Chosen> {
    const named = namedAgent(words.body, slug, agents);
    switch (named.is) {
      case "unknown":
        return { is: "unknown" };
      case "several":
        return { is: "unclear" };
      case "agent": {
        const { agent } = named;
        // One not everyone may use is told of only to whoever may.
        const known =
          agent.scope === "workspace" ||
          agent.id === holder?.agentId ||
          (await askerOf(mention, agent.id)).may;
        return known ? named : { is: "unknown" };
      }
    }
    const of = (id: string | null | undefined) =>
      agents.find((agent) => agent.id === id);
    const agent =
      of(await agentAnswered({ api, store }, mention, words)) ??
      of(holder?.agentId) ??
      of(await store.lastCalled(mention)) ??
      (agents.length === 1 ? agents[0] : undefined);
    return agent === undefined
      ? { is: "unclear" }
      : { is: "agent", agent, rest: named.rest };
  }

  const turnTextOf = async (
    { mention, api, repository, words, writers }: Read,
    confirmed: boolean,
    goal?: { goal: string; doneWhen: string },
  ) =>
    mentionTurnText({
      login: words.author?.login ?? mention.authorLogin,
      repository,
      number: mention.number,
      kind: words.onPullRequest ? "pull request" : "issue",
      body: words.body,
      confirmed,
      material: await mentionMaterial({
        api,
        words,
        item: await itemOf(api, words),
        writers,
        task: null,
        changes: false,
      }),
      ...(goal === undefined ? {} : { goal }),
    });

  /** Asked anew just before a turn is queued: a model was asked in between. */
  const stillWrites = ({ api, words }: Read): Promise<boolean> =>
    writersOf(api)(words.author);

  /** Gives it to the session that has the work, once that has nothing to end. */
  async function route(
    read: Read,
    to: MentionHolder,
    asksChange: boolean,
  ): Promise<void> {
    const { mention } = read;
    const { sessionId, agentId } = to;
    const wait = () =>
      store.waits(
        mention,
        { sessionId, agentId, asksChange },
        soon(BUSY_AGAIN_MS),
      );
    if (to.stands === "busy") return wait();
    if (!(await stillWrites(read))) return store.settle(mention, "not_writer");
    const { may } = await askerOf(mention, agentId);
    const handed = await store.hand(mention, {
      sessionId,
      message: await turnTextOf(read, may),
      asksChange,
    });
    switch (handed.outcome) {
      case "queued":
        return;
      case "busy":
        return wait();
      case "not_permitted":
        return tell(read, "cannot_work", "failed", agentId);
      // Looked at anew, as it stands by then.
      default:
        return store.again(mention.id, soon(0));
    }
  }

  async function startNew(
    read: Read,
    agent: NamedAgent,
    decision: Extract<MentionDecision, { tool: "spawn_task" }>,
    after: MentionHolder | null,
    role: MentionRole,
  ): Promise<void> {
    const { mention } = read;
    const { asksChange, goal, doneWhen } = decision;
    let sessionId = await store.startedSession(mention);
    if (sessionId === null) {
      if (!(await stillWrites(read))) {
        return store.settle(mention, "not_writer");
      }
      const asker = await askerOf(mention, agent.id);
      if (!asker.may) return refuse(read, asker.reason, agent.id);
      const started = await deps.start({
        mention,
        agentId: agent.id,
        writer: asker.writer,
        message: await turnTextOf(read, true, { goal, doneWhen }),
        title: goal,
        asksChange,
        after: after?.sessionId ?? null,
      });
      switch (started.outcome) {
        case "started":
          sessionId = started.sessionId;
          break;
        case "later":
          return store.again(mention.id, soon(FAILED_AGAIN_MS), true);
        case "not_permitted":
          return refuse(read, "no_agent_use", agent.id);
        default:
          return tell(read, started.outcome, "failed", agent.id);
      }
    }
    await store.started(mention, {
      sessionId,
      agentId: agent.id,
      asksChange,
      role,
      onPullRequest: read.words.onPullRequest,
    });
  }

  /** What a comment that may be worked on is to become, and doing it. */
  async function decide(
    read: Read,
    agent: NamedAgent,
    /** The agent's session on it, as it stands. */
    task: MentionHolder | null,
    holder: MentionHolder | null,
  ): Promise<void> {
    const { mention, api, repository, words, writers } = read;
    const { workspaceId, number } = mention;
    const open = task?.stands === "open" || task?.stands === "busy";
    let root: BudgetRoot;
    if (open) root = await deps.rootOf(task.sessionId);
    else {
      const asker = await askerOf(mention, agent.id);
      if (!asker.may) return refuse(read, asker.reason, agent.id);
      root = { kind: "user", userId: asker.writer.userId };
    }
    await api.markSeen(words.source, { number, id: words.id });
    // One that waited for its session, or whose session a crash hid.
    if (open && mention.state === "waiting") {
      return route(read, task, mention.asksChange);
    }
    const judged = await deps.judge({
      workspaceId,
      agentId: agent.id,
      root,
      scene: {
        repository,
        number,
        kind: words.onPullRequest ? "pull request" : "issue",
        held: open,
      },
      material: await mentionMaterial({
        api,
        words,
        item: await itemOf(api, words),
        writers,
        task: open ? { working: task.stands === "busy" } : null,
        changes: true,
      }),
      comment: visibleText(words.body),
    });
    if (judged.outcome === "later") {
      return store.again(mention.id, soon(FAILED_AGAIN_MS), true);
    }
    if (judged.outcome === "refused") {
      return tell(read, "cannot_work", "failed", agent.id);
    }
    if (judged.outcome === "undecided") {
      return open
        ? route(read, task, false)
        : tell(read, "no_answer", "failed", agent.id);
    }
    const { decision } = judged;
    switch (decision.tool) {
      case "no_reply":
        return store.settle(mention, "no_reply", { agentId: agent.id });
      case "reply": {
        const refused = await deps.checkText({ body: decision.body });
        if (refused !== null) {
          return tell(read, "no_answer", "failed", agent.id);
        }
        const at = { agentId: agent.id, seenBy: null };
        const answerId = await post(read, decision.body, at);
        return store.settle(mention, "answered", { ...at, answerId });
      }
      case "route_to_task":
        return open
          ? route(read, task, decision.asksChange)
          : tell(read, "no_answer", "failed", agent.id);
      case "spawn_task": {
        const held = holder !== null && holder.stands !== "ended";
        // Work apart from an open task's leaves the pull request with it.
        const role = open ? null : held ? "guest" : "holder";
        return startNew(read, agent, decision, open ? null : task, role);
      }
    }
  }

  /** One nothing was decided of yet, or that waits for its session. */
  async function judgeOne(work: Work): Promise<void> {
    const { mention, api, slug } = work;
    const { source, number, commentId } = mention;
    const words = await api.readWords(source, { number, id: commentId });
    const { author } = words ?? {};
    if (
      words === null ||
      author == null ||
      author.id !== mention.authorId ||
      !(await isCall({ api, store }, mention, words, slug))
    ) {
      return store.settle(mention, "gone");
    }
    if (author.isBot) return store.settle(mention, "not_a_person");
    const writers = writersOf(api);
    if (!(await writers(author))) return store.settle(mention, "not_writer");
    if ((await writtenBy(api, words)).by === "other") {
      return store.settle(mention, "edited_by_other");
    }
    const { workspaceId, repositoryId } = mention;
    const [callable] = await store.callable(workspaceId);
    const agents =
      (callable &&
        (await agentsByRepository(gate, workspaceId, callable.agents)).get(
          repositoryId,
        )) ??
      [];
    if (agents.length === 0) return store.settle(mention, "repository_off");

    const read: Read = {
      ...work,
      words,
      writers,
      locale: localeOf(words.body),
    };
    const holder = await store.holder(mention);
    const chosen = await choose(read, agents, holder);
    if (chosen.is !== "agent") {
      const names = agents
        .filter(({ scope }) => scope === "workspace")
        .map(({ name }) => name);
      const why =
        chosen.is === "unknown" ? "unknown_agent" : ("which_agent" as const);
      return tell(read, why, why, null, names);
    }
    const { agent, rest } = chosen;
    const task =
      holder?.agentId === agent.id
        ? holder
        : ((await store.guests(mention)).find(
            ({ agentId }) => agentId === agent.id,
          ) ?? null);
    if (task?.stands === "hidden") {
      return store.settle(mention, "session_hidden", { agentId: agent.id });
    }
    if (asksToStop(rest)) return stop(read, agent, task);
    if (task?.stands === "stopped") {
      return tell(read, "session_stopped", "session_stopped", agent.id);
    }
    return decide(read, agent, task, holder);
  }

  async function stop(
    read: Read,
    agent: NamedAgent,
    task: MentionHolder | null,
  ): Promise<void> {
    if (task === null || task.stands === "ended" || task.stands === "stopped") {
      return tell(read, "nothing_to_stop", "answered", agent.id);
    }
    const { mention } = read;
    const stopped = await deps.stop({
      mention,
      sessionId: task.sessionId,
      writer: await store.linkedWriter(mention.workspaceId, mention.authorId),
    });
    switch (stopped) {
      case "stopped":
        return tell(read, "stopped", "stopped", agent.id);
      case "nothing_running":
        return tell(read, "nothing_to_stop", "answered", agent.id);
      case "not_permitted":
        return tell(read, "not_stopped", "failed", agent.id);
    }
  }

  /** The API and names to work on it with; null where none is to be had. */
  async function workOn(mention: GitHubMention): Promise<Work | null> {
    const work = await gate.mentionWork(mention, async () => {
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

  /** One a turn has: tells how it ended, once it has. */
  async function finish(mention: GitHubMention): Promise<void> {
    const { id, agentId, sessionId } = mention;
    const end = await store.turnEnd(mention);
    switch (end.outcome) {
      case "running":
        return store.again(id, soon(TURN_AGAIN_MS));
      case "waits":
        return store.again(id, soon(WAITS_AGAIN_MS));
      case "over":
        return store.settle(mention, "answered");
    }
    const work = await workOn(mention);
    if (work === null) return store.settle(mention, "repository_off");
    const { source, number, commentId } = mention;
    const words = await work.api.readWords(source, { number, id: commentId });
    // Deleted since, there is nobody there to tell.
    if (words === null) return store.settle(mention, "gone");
    const { outcome, sequence } = end;
    let text = end.text?.trim() ?? "";
    if (outcome === "answered" && text !== "") {
      const refused = await deps.checkText({ body: text });
      if (refused?.refusal === "secret_check_unfinished") {
        if (mention.attempts < FAILURES_TOLD) {
          return store.again(id, soon(FAILED_AGAIN_MS), true);
        }
        text = "";
      } else if (refused !== null) text = "";
    }
    const answered = outcome === "answered" && text !== "";
    const reply: MentionReply =
      outcome === "stopped"
        ? "stopped"
        : outcome === "refused"
          ? "cannot_work"
          : "failed";
    const answerId = await post(
      work,
      answered ? text : mentionReply(reply, localeOf(words.body)),
      {
        agentId,
        // The one it was started for sees it; whose another's is may not.
        seenBy: sequence === 1 ? sessionId : null,
        key: `:${sequence}`,
      },
    );
    if (outcome === "stopped") {
      return store.settle(mention, "stopped", { answerId });
    }
    if (!answered) return store.settle(mention, "failed", { answerId });
    await store.told(mention, { sequence, answerId });
  }

  async function step(mention: GitHubMention): Promise<void> {
    if (mention.state === "working") return finish(mention);
    if (mention.state === "waiting") {
      const there = [
        await store.holder(mention),
        ...(await store.guests(mention)),
      ].find((one) => one?.sessionId === mention.sessionId);
      if (there?.stands === "busy") {
        return store.again(mention.id, soon(BUSY_AGAIN_MS));
      }
    }
    const work = await workOn(mention);
    return work === null
      ? store.settle(mention, "repository_off")
      : judgeOne(work);
  }

  async function failed(mention: GitHubMention, error: unknown): Promise<void> {
    const retryAt = error instanceof GitHubCallError ? error.retryAt : null;
    const givenUp = retryAt === null && mention.attempts >= FAILURES_TOLD;
    logger.warn("A comment that called an agent was not worked on", {
      mention_id: mention.id,
      tried_again: !givenUp,
      error: error instanceof Error ? error.name : "error",
    });
    if (givenUp) return store.settle(mention, "failed");
    const after = soon(FAILED_AGAIN_MS * 2 ** Math.min(mention.attempts, 5));
    await store.again(
      mention.id,
      retryAt !== null && retryAt > after ? retryAt : after,
      true,
    );
  }

  async function runOnce(stopped: () => boolean = () => false): Promise<void> {
    while (!stopped()) {
      const due = await store.due(AT_ONCE);
      if (due.length === 0) return;
      await Promise.all(
        due.map((mention) =>
          step(mention).catch((error: unknown) => failed(mention, error)),
        ),
      );
    }
  }

  return {
    runOnce,
    start: (): Polling & { wake(): void } =>
      startPolling(PASS_EVERY_MS, runOnce, (error) =>
        logger.warn("The pass over calls on GitHub failed", {
          error: String(error),
        }),
      ),
  };
}

type Answering = {
  /** Whose line it opens with; null for the platform's own words. */
  agentId: string | null;
  /** The session its line links to, for a reader who may open it. */
  seenBy: string | null;
  /** Tells a later answer to the same comment from the first. */
  key?: string;
};

async function itemOf(
  api: Pick<GitHubMentionApi, "readWords">,
  words: GitHubWords,
): Promise<GitHubWords> {
  if (words.source === "item") return words;
  const item = await api.readWords("item", { number: words.number, id: 0 });
  if (item === null) throw new Error("the issue or pull request is gone");
  return item;
}
