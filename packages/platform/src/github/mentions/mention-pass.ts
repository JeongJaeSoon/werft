import type { UserLocale } from "@werft-ai/contracts";
import type { WrittenTextCheck } from "../../action/index.ts";
import type { BudgetRoot } from "../../limits/index.ts";
import { type Polling, startPolling } from "../../polling.ts";
import {
  GitHubCallError,
  GitHubGateError,
  GitHubUnavailableError,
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
  MentionTurnInLine,
  MentionTurnLeft,
  NamedAgent,
} from "../ports/github-mention-store.ts";
import { agentAnswered, isCall, writtenBy } from "./mention-calls.ts";
import type {
  judgeMention,
  MentionDecision,
  MentionJudged,
} from "./mention-decision.ts";
import { createMentionLater, heardOf } from "./mention-later.ts";
import {
  mentionMaterial,
  type WritersThere,
  writersOf,
} from "./mention-material.ts";
import {
  createMentionPosts,
  type MentionPostDeps,
  type MentionWork,
  mentionAnswering,
} from "./mention-posts.ts";
import {
  agentsByRepository,
  failureOf,
  type RepositoriesKnown,
} from "./mention-read.ts";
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
/** Past this many failures in a row it is let go, and its writer told. */
const FAILURES_TOLD = 8;
/** What asks for work is not begun later than this after it was written. */
const CALL_KEPT_MS = 24 * 60 * 60_000;
/** About a day of tries at the longest wait between two. */
const TRIES_OF_A_DAY = CALL_KEPT_MS / (FAILED_AGAIN_MS * 2 ** 5);
const TURNS_CONFIRMED = 100;
const DECISIONS_KEPT = 1_000;

/** What came of starting the session a comment asks for. */
export type MentionStart =
  | { outcome: "started"; sessionId: string }
  /** The writer may not have the agent work, as the session's start judged. */
  | { outcome: "not_permitted" }
  /** The agent's budget, its model or a pause keeps it from working. */
  | { outcome: "cannot_work" }
  | { outcome: "failed" }
  | { outcome: "later" };

export type MentionPassDeps = MentionPostDeps & {
  store: GitHubMentionStore;
  repositoriesKnown: RepositoriesKnown;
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
  /**
   * Stops the session's work, as whoever asked for it first or the writer.
   * With `turn` that one alone, and the session goes on with the rest.
   */
  stop(input: {
    mention: GitHubMention;
    sessionId: string;
    writer: LinkedWriter | null;
    turn?: Pick<MentionTurnLeft, "sequence" | "waitId">;
  }): Promise<"stopped" | "nothing_running" | "not_permitted">;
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

/** One whose words were read and are the writer's own. */
type Read = MentionWork & {
  words: GitHubWords;
  writers: WritersThere;
  locale: UserLocale;
  /** What people who may write there wrote after it. */
  later: GitHubWords[];
};

/** The agents of the repository, as the writer of a comment may know them. */
type Agents = {
  all: readonly NamedAgent[];
  /** Everyone's, or ones the writer may use. */
  known: readonly NamedAgent[];
  /** Those, and the ones seen at work on the issue or pull request. */
  named: readonly NamedAgent[];
  answered: string | null;
};

type Chosen =
  /** `named`: by its name or an answer to it, not for being there. */
  | { is: "agent"; agent: NamedAgent; rest: string; named: boolean }
  | { is: "unknown" }
  | { is: "unclear"; rest: string };

/** Whether its work there may be stopped: what it does elsewhere is not. */
const atWork = ({ stands, hasPart }: MentionHolder) =>
  hasPart && (stands === "open" || stands === "busy");

/** Whether what failed is GitHub's, and may well pass. */
const passes = (error: unknown): boolean =>
  error instanceof GitHubUnavailableError ||
  (error instanceof GitHubCallError &&
    (error.retryAt !== null ||
      error.status === null ||
      error.status === 429 ||
      error.status >= 500));

/**
 * Works on the comments that called an agent: who may ask, which agent it is
 * for, what is to be done with it, and the one answer where it was written.
 * Who may ask is settled before a model is asked anything. Each step can be
 * done over, so a replica that stops in the middle loses and repeats nothing.
 */
export function createMentionPass(deps: MentionPassDeps) {
  const { store, gate, logger } = deps;
  const { workOn, standing, post } = createMentionPosts(deps);
  const { saidAfter, callsOff } = createMentionLater({ store });
  const now = deps.now ?? (() => new Date());
  const soon = (ms: number) => new Date(now().getTime() + ms);
  const tooLate = ({ calledAt }: GitHubMention) =>
    now().getTime() - +calledAt > CALL_KEPT_MS;
  /**
   * What a model decided of a comment, by all people wrote of it: one whose
   * answer could not be posted is not decided on again.
   */
  const decided = new Map<string, { of: string; decision: MentionDecision }>();
  /** Turns whose writer could not be asked of, by when to ask next. */
  const unconfirmed = new Map<number, { tries: number; at: number }>();

  /** Null, or a thrown error where the repository may be there after all. */
  function gone(repositoryId: string): null {
    if (deps.repositoriesKnown(repositoryId)) return null;
    throw new GitHubUnavailableError("the repositories are not read yet");
  }

  const workOf = async (
    mention: GitHubMention,
    turnOf?: Parameters<typeof workOn>[1],
  ): Promise<MentionWork | null> =>
    (await workOn(mention, turnOf)) ?? gone(mention.repositoryId);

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

  const knownTo = async (mention: GitHubMention, agent: NamedAgent) =>
    agent.scope === "workspace" || (await askerOf(mention, agent.id)).may;

  /** The agent, where an answer to the comment may open with its line. */
  async function signedBy(
    mention: GitHubMention,
    agentId: string | null,
  ): Promise<string | null> {
    if (agentId === null) return null;
    const [callable] = await store.callable(mention.workspaceId);
    const agent = callable?.agents.find(({ id }) => id === agentId);
    return agent !== undefined && (await knownTo(mention, agent))
      ? agentId
      : null;
  }

  /** Says one of the platform's own sentences, and is done with it. */
  async function tell(
    read: Pick<Read, keyof MentionWork | "locale">,
    reply: MentionReply,
    outcome: GitHubMentionOutcome,
    of: { agentId: string | null; sessionId?: string | null } = {
      agentId: null,
    },
    names?: readonly string[],
  ): Promise<void> {
    const text = mentionReply(
      reply,
      read.locale,
      names && { slug: read.slug, names },
    );
    const agentId = await signedBy(read.mention, of.agentId);
    const { sessionId = null } = of;
    const answerId = await post(read, text, { agentId, sessionId });
    await store.settle(read.mention, outcome, { agentId, answerId });
  }

  /** Why nothing is done, said once on each issue or pull request. */
  async function refuse(
    read: Read,
    reason: MentionReasonTold,
    agentId: string | null,
  ) {
    if (await store.toldBefore(read.mention, reason)) {
      return store.settle(read.mention, "told_before", { agentId });
    }
    const answerId = await post(read, mentionReply(reason, read.locale), {
      // Which agent it would have been is not theirs to know.
      agentId: null,
      sessionId: null,
    });
    return store.settle(read.mention, reason, { agentId, answerId });
  }

  /** The repository's agents; null where it has none now. */
  async function agentsThere({
    workspaceId,
    repositoryId,
  }: GitHubMention): Promise<NamedAgent[] | null> {
    const [callable] = await store.callable(workspaceId);
    if (callable === undefined) return gone(repositoryId);
    const { by, whole } = await agentsByRepository(
      gate,
      workspaceId,
      callable.agents,
    );
    // With one missing, a name could be told to be nobody's.
    if (!whole) throw new GitHubUnavailableError("an agent could not be read");
    return by.get(repositoryId) ?? gone(repositoryId);
  }

  async function agentsFor(
    { mention, api, words }: Omit<Read, "later">,
    all: readonly NamedAgent[],
    there: readonly MentionHolder[],
  ): Promise<Agents> {
    const known: NamedAgent[] = [];
    for (const agent of all) {
      if (await knownTo(mention, agent)) known.push(agent);
    }
    const answered = await agentAnswered({ api, store }, mention, words);
    const seen = new Set([
      answered,
      ...there
        .filter(({ stands }) => stands !== "hidden")
        .map(({ agentId }) => agentId),
    ]);
    const named = all.filter(
      (agent) => known.includes(agent) || seen.has(agent.id),
    );
    return { all, known, named, answered };
  }

  /**
   * Which agent the comment is for: the one it names, the one it answers, the
   * one that has the work, the one called there last, or the only one there.
   * One its writer may not know of is as if it were not there.
   */
  async function choose(
    { mention, words, slug }: Omit<Read, "later">,
    { all, known, named, answered }: Agents,
    holder: MentionHolder | null,
  ): Promise<Chosen> {
    const says = namedAgent(words.body, slug, named);
    switch (says.is) {
      case "agent":
        return { ...says, named: true };
      case "unknown":
        return says;
      case "several":
        return { is: "unclear", rest: "" };
    }
    const of = (id: string | null | undefined, among = all) =>
      among.find((agent) => agent.id === id);
    const agent =
      of(answered) ??
      of(holder?.agentId) ??
      of(await store.lastCalled(mention), known) ??
      (known.length === 1 ? known[0] : undefined);
    const { rest } = says;
    return agent === undefined
      ? { is: "unclear", rest }
      : { is: "agent", agent, rest, named: agent.id === answered };
  }

  const turnTextOf = async (
    { mention, api, repository, words, writers, later }: Read,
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
      later: later.length > 0,
      material: await mentionMaterial({
        api,
        words,
        item: await itemOf(api, words),
        writers,
        task: null,
        changes: false,
        later,
      }),
      ...(goal === undefined ? {} : { goal }),
    });

  /**
   * Asked anew just before a turn is queued: a model was asked in between.
   * False where that settled it, or has it looked at once more.
   */
  async function mayBegin(read: Read): Promise<boolean> {
    const { mention, api, words, later } = read;
    if (!(await store.begins())) {
      await store.again(mention.id, soon(BUSY_AGAIN_MS));
      return false;
    }
    if (!(await writersOf(api)(words.author))) {
      await store.settle(mention, "not_writer");
      return false;
    }
    const heard = heardOf(await saidAfter(read, words, writersOf(api)));
    if (heard !== heardOf(later)) {
      await store.again(mention.id, soon(0));
      return false;
    }
    await store.willBegin(mention.id, heard);
    return true;
  }

  /** Gives it to the session that has the work, once that has nothing to end. */
  async function route(
    read: Read,
    to: Pick<MentionHolder, "sessionId" | "agentId" | "stands">,
    asksChange: boolean,
    /** Its own session, taken out of line before it began. */
    own?: { goal: string; doneWhen: string },
  ): Promise<void> {
    const { mention } = read;
    const { sessionId, agentId } = to;
    const wait = () =>
      store.waits(
        mention,
        { sessionId, agentId, asksChange },
        soon(BUSY_AGAIN_MS),
      );
    const waitsBefore = async () =>
      (await store.before(mention)).some(
        (one) => one.state === "waiting" && one.sessionId === sessionId,
      );
    if (to.stands === "busy" || (await waitsBefore())) return wait();
    if (!(await mayBegin(read))) return;
    const { may } = await askerOf(mention, agentId);
    const handed = await store.hand(mention, {
      sessionId,
      message: await turnTextOf(read, may, own),
      asksChange,
    });
    switch (handed.outcome) {
      case "queued":
        return;
      case "busy":
        return wait();
      case "not_permitted":
        return tell(read, "cannot_work", "failed", to);
      // Looked at anew, as it stands by then.
      default:
        return own === undefined
          ? store.again(mention.id, soon(0))
          : tell(read, "failed", "failed", to);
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
    const before = await store.startedSession(mention);
    let sessionId = before?.begun === true ? before.sessionId : null;
    if (sessionId === null) {
      const asker = await askerOf(mention, agent.id);
      if (!asker.may) return refuse(read, asker.reason, agent.id);
      if (before !== null) {
        const own = { ...before, agentId: agent.id, stands: "open" as const };
        return route(read, own, asksChange, { goal, doneWhen });
      }
      if (!(await mayBegin(read))) return;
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
          return tell(read, started.outcome, "failed", { agentId: agent.id });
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

  /** The model's decision; of what it decided before, the same one. */
  async function judged(
    { mention, api, repository, words, writers, later }: Read,
    agent: NamedAgent,
    root: BudgetRoot,
    task: MentionHolder | null,
  ): Promise<MentionJudged> {
    const { workspaceId, number } = mention;
    const of = JSON.stringify([
      agent.id,
      words.body,
      task?.sessionId ?? null,
      later.map(({ nodeId, body }) => [nodeId, body]),
    ]);
    const before = decided.get(mention.id);
    if (before?.of === of) {
      return { outcome: "decided", decision: before.decision };
    }
    const judgment = await deps.judge({
      workspaceId,
      agentId: agent.id,
      root,
      scene: {
        repository,
        number,
        kind: words.onPullRequest ? "pull request" : "issue",
        held: task !== null,
        later: later.length > 0,
      },
      material: await mentionMaterial({
        api,
        words,
        item: await itemOf(api, words),
        writers,
        task: task && { working: task.stands === "busy" },
        changes: true,
        later,
      }),
      comment: visibleText(words.body),
    });
    if (judgment.outcome === "decided") {
      if (decided.size >= DECISIONS_KEPT) decided.clear();
      decided.set(mention.id, { of, decision: judgment.decision });
    }
    return judgment;
  }

  /** What a comment that may be worked on is to become, and doing it. */
  async function decide(
    read: Read,
    agent: NamedAgent,
    /** The agent's session on it, as it stands. */
    task: MentionHolder | null,
    holder: MentionHolder | null,
  ): Promise<void> {
    const { mention, api, words } = read;
    const open =
      task?.stands === "open" || task?.stands === "busy" ? task : null;
    const by = { agentId: agent.id, sessionId: open?.sessionId ?? null };
    let root: BudgetRoot;
    if (open !== null) root = await deps.rootOf(open.sessionId);
    else {
      const asker = await askerOf(mention, agent.id);
      if (!asker.may) return refuse(read, asker.reason, agent.id);
      root = { kind: "user", userId: asker.writer.userId };
    }
    await api.markSeen(words.source, { number: mention.number, id: words.id });
    // One that waited for its session, or whose session a crash hid.
    if (open !== null && mention.state === "waiting") {
      return route(read, open, mention.asksChange);
    }
    const judgment = await judged(read, agent, root, open);
    if (judgment.outcome === "later") {
      return store.again(mention.id, soon(FAILED_AGAIN_MS), true);
    }
    if (judgment.outcome === "refused") {
      return tell(read, "cannot_work", "failed", by);
    }
    if (judgment.outcome === "undecided") {
      return open !== null
        ? route(read, open, false)
        : tell(read, "no_answer", "failed", by);
    }
    const { decision } = judgment;
    switch (decision.tool) {
      case "no_reply":
        return store.settle(mention, "no_reply", { agentId: agent.id });
      case "reply": {
        const refused = await deps.checkText({ body: decision.body });
        if (refused !== null) {
          return tell(read, "no_answer", "failed", by);
        }
        const answerId = await post(read, decision.body, {
          ...by,
          agentId: await signedBy(mention, agent.id),
        });
        return store.settle(mention, "answered", {
          agentId: agent.id,
          answerId,
        });
      }
      case "route_to_task":
        return open !== null
          ? route(read, open, decision.asksChange)
          : tell(read, "no_answer", "failed", by);
      case "spawn_task": {
        const held = holder !== null && holder.stands !== "ended";
        // Work apart from an open task's leaves the pull request with it.
        const role = open !== null ? null : held ? "guest" : "holder";
        const after = open !== null ? null : task;
        return startNew(read, agent, decision, after, role);
      }
    }
  }

  /** Read anew as its writer's own words; null where that settled it. */
  async function readAgain(
    work: MentionWork,
  ): Promise<Omit<Read, "later"> | null> {
    const { mention, api, slug } = work;
    const { source, number, commentId } = mention;
    const over = async (outcome: GitHubMentionOutcome) => {
      await store.settle(mention, outcome);
      return null;
    };
    const words = await api.readWords(source, { number, id: commentId });
    const { author } = words ?? {};
    if (
      words === null ||
      author == null ||
      author.id !== mention.authorId ||
      !(await isCall({ api, store }, mention, words, slug))
    ) {
      return over("gone");
    }
    if (author.isBot) return over("not_a_person");
    const writers = writersOf(api);
    if (!(await writers(author))) return over("not_writer");
    if ((await writtenBy(api, words)).by === "other") {
      return over("edited_by_other");
    }
    return { ...work, words, writers, locale: localeOf(words.body) };
  }

  /** One nothing was decided of yet, or that waits for its session. */
  async function judgeOne(work: MentionWork): Promise<void> {
    const { mention } = work;
    const found = await readAgain(work);
    if (found === null) return;
    const all = await agentsThere(mention);
    if (all === null) return store.settle(mention, "repository_off");
    // What a crash hid has begun: neither its age nor a stop is new to it.
    const begun = (await store.startedSession(mention))?.begun === true;
    if (!begun && tooLate(mention)) return tell(found, "late", "late");

    const holder = await store.holder(mention);
    const guests = await store.guests(mention);
    const there = holder === null ? guests : [holder, ...guests];
    const agents = await agentsFor(found, all, there);
    const chosen = await choose(found, agents, holder);
    const agent = chosen.is === "agent" ? chosen.agent : null;
    const only = chosen.is === "agent" && chosen.named ? chosen.agent.id : null;
    const asksStop = chosen.is !== "unknown" && asksToStop(chosen.rest);
    if (mention.state === "received") {
      const asks = { asksStop, named: only, agentId: agent?.id ?? null };
      if (!(await store.itsTurn(mention, asks))) {
        return store.again(mention.id, soon(0));
      }
    }
    const task = there.find(({ agentId }) => agentId === agent?.id) ?? null;
    const meant = ({ agentId }: { agentId: string }) =>
      only === null || agentId === only;
    const working = asksStop ? there.filter(atWork).filter(meant) : [];
    const left = asksStop ? (await store.turnsLeft(mention)).filter(meant) : [];
    if (task?.stands === "hidden" && working.length + left.length === 0) {
      return store.settle(mention, "session_hidden", { agentId: task.agentId });
    }
    if (asksStop) return stop(found, working, left, { agent, task, only });
    const { words, writers } = found;
    const read: Read = {
      ...found,
      later: await saidAfter(found, words, writers),
    };
    if (!begun && (await callsOff(read, read.later, agents.named, agent))) {
      return store.settle(mention, "stopped", { agentId: agent?.id ?? null });
    }
    if (chosen.is !== "agent") return askWhich(read, chosen.is, agents);
    if (task?.stands === "stopped") {
      return tell(read, "session_stopped", "session_stopped", task);
    }
    return decide(read, chosen.agent, task, holder);
  }

  /** No agent is known by what the comment says. */
  async function askWhich(
    read: Read,
    is: Exclude<Chosen["is"], "agent">,
    { all, known }: Agents,
  ): Promise<void> {
    if (is === "unclear" && known.length === 0) {
      const { workspaceId, authorId } = read.mention;
      const linked = await store.linkedWriter(workspaceId, authorId);
      const only = all.length === 1 ? (all[0]?.id ?? null) : null;
      return refuse(read, linked ? "no_agent_use" : "not_linked", only);
    }
    const names = all
      .filter(({ scope }) => scope === "workspace")
      .map(({ name }) => name);
    const why = is === "unknown" ? "unknown_agent" : "which_agent";
    return tell(read, why, why, undefined, names);
  }

  /**
   * Stops what was asked for there before it, of the agent it means or, where
   * it means none, of each, one it did not wait for among them; and what the
   * sessions `there` are doing on it, wherever that was asked for. Of a session
   * whose part there is over the turns `left` alone are stopped.
   */
  async function stop(
    read: Omit<Read, "later">,
    there: readonly MentionHolder[],
    left: readonly MentionTurnLeft[],
    {
      agent,
      task,
      only,
    }: {
      agent: NamedAgent | null;
      /** The agent's session there, as it stands. */
      task: MentionHolder | null;
      only: string | null;
    },
  ): Promise<void> {
    const { mention } = read;
    let done = false;
    let kept = false;
    if (only !== null) {
      for (const one of await store.passedBy(mention, only)) {
        await store.settle(one, "stopped", { agentId: only });
        done = true;
      }
    }
    const meant = async () =>
      (await store.before(mention)).filter(
        ({ agentId }) => only === null || agentId === only,
      );
    let earlier = await meant();
    const work = [...there, ...left, ...earlier].filter(
      (one) => one.agentId !== null,
    );
    for (;;) {
      const waiting = earlier.filter(({ state }) => state === "waiting");
      if (waiting.length === 0) break;
      for (const one of waiting) await store.settle(one, "stopped");
      done = true;
      earlier = await meant();
    }
    const sessions = new Set([
      ...earlier.flatMap((one) => one.sessionId ?? []),
      ...there.map(({ sessionId }) => sessionId),
    ]);
    const { workspaceId, authorId } = mention;
    const writer = await store.linkedWriter(workspaceId, authorId);
    for (const sessionId of sessions) {
      const stopped = await deps.stop({ mention, sessionId, writer });
      if (stopped === "not_permitted") kept = true;
      if (stopped !== "stopped") continue;
      done = true;
      // Told here: the ones it was doing need no word of their own.
      for (const one of earlier) {
        if (one.sessionId === sessionId) await store.settle(one, "stopped");
      }
    }
    for (const { sessionId, ...turn } of left) {
      if (sessions.has(sessionId)) continue;
      const stopped = await deps.stop({ mention, sessionId, writer, turn });
      if (stopped === "not_permitted") kept = true;
      if (stopped === "stopped") done = true;
    }
    // Whose work it was signs it; the work of several is no one agent's.
    const [agentId = agent?.id ?? null, ...others] = new Set(
      work.map((one) => one.agentId),
    );
    const own = [...work, ...(task === null ? [] : [task])].find(
      (one) => one.agentId === agentId && one.sessionId !== null,
    );
    const by =
      others.length > 0
        ? { agentId: null }
        : { agentId, sessionId: own?.sessionId ?? null };
    const { onPullRequest } = read.words;
    if (done || (await store.calledOff(mention, only))) {
      if (kept) return tell(read, "some_stopped", "stopped", by);
      if (only !== null) return tell(read, "stopped", "stopped", by);
      const all = onPullRequest ? "all_stopped" : "all_stopped_issue";
      return tell(read, all, "stopped", by);
    }
    if (kept) return tell(read, "not_stopped", "failed", by);
    const none = onPullRequest ? "nothing_to_stop" : "nothing_to_stop_issue";
    return tell(read, none, "answered", by);
  }

  /**
   * One a turn has: says how it ended, once it has, where the agent itself
   * wrote no answer. The answer is only ever the agent's own call.
   */
  async function finish(mention: GitHubMention): Promise<void> {
    const { id } = mention;
    const end = await store.turnEnd(mention);
    switch (end.outcome) {
      case "running":
        return store.again(id, soon(TURN_AGAIN_MS));
      case "waits":
        return store.again(id, soon(WAITS_AGAIN_MS));
      case "over":
        return store.settle(mention, end.answered ? "answered" : "failed");
    }
    const { source, number, commentId, sessionId } = mention;
    const work = await workOf(
      mention,
      sessionId === null ? undefined : { sessionId, actor: null },
    );
    if (work === null) return store.settle(mention, "repository_off");
    const words = await work.api.readWords(source, { number, id: commentId });
    // Deleted since, there is nobody there to tell.
    if (words === null) return store.settle(mention, "gone");
    const { outcome, sequence, key } = end;
    let written = end.posted;
    if (written === null) {
      // On GitHub, where the agent's call was cut off before it was kept.
      written = await standing(work, `:${key}`);
      if (written !== null) await store.posted(id, key, written);
    }
    // What it went on with after its first answer may have nothing to add.
    if (written === null && outcome === "ended" && mention.answerId !== null) {
      return store.told(mention, { sequence, answerId: mention.answerId });
    }
    const answerId =
      written ??
      (await post(
        work,
        mentionReply(ENDED_REPLY[outcome], localeOf(words.body)),
        {
          ...mentionAnswering(mention, key),
          agentId: await signedBy(mention, mention.agentId),
        },
      ).catch((error: unknown) => {
        if (error instanceof GitHubGateError) return null;
        throw error;
      }));
    if (answerId === null) {
      // The session may write nothing there any more, so nothing is told.
      const ended = outcome === "stopped" ? "stopped" : "failed";
      return store.settle(mention, ended);
    }
    switch (outcome) {
      case "stopped":
        return store.settle(mention, "stopped", { answerId });
      case "ended":
        return store.told(mention, { sequence, answerId });
      default:
        return store.settle(mention, "failed", { answerId });
    }
  }

  async function step(mention: GitHubMention): Promise<void> {
    if (mention.state === "working") return finish(mention);
    if (mention.state === "waiting" && !tooLate(mention)) {
      const there = [
        await store.holder(mention),
        ...(await store.guests(mention)),
      ].find((one) => one?.sessionId === mention.sessionId);
      if (there?.stands === "busy") {
        return store.again(mention.id, soon(BUSY_AGAIN_MS));
      }
    }
    const work = await workOf(mention);
    return work === null
      ? store.settle(mention, "repository_off")
      : judgeOne(work);
  }

  /** Lets one go that could not be worked on; its writer is told if at all. */
  async function letGo(mention: GitHubMention): Promise<void> {
    try {
      const work = await workOn(mention);
      const read = work && (await readAgain(work));
      if (read !== null) {
        const why = tooLate(mention) ? "late" : "failed";
        return await tell(read, why, why);
      }
    } catch (error) {
      logger.warn("Nobody was told that a comment was not worked on", {
        mention_id: mention.id,
        error: error instanceof Error ? error.name : "error",
      });
    }
    await store.settle(mention, "failed");
  }

  async function failed(mention: GitHubMention, error: unknown): Promise<void> {
    const retryAt = error instanceof GitHubCallError ? error.retryAt : null;
    const { state, attempts } = mention;
    const givenUp = passes(error)
      ? state === "working"
        ? attempts >= TRIES_OF_A_DAY
        : tooLate(mention)
      : attempts >= FAILURES_TOLD;
    logger.warn("A comment that called an agent was not worked on", {
      mention_id: mention.id,
      tried_again: !givenUp,
      ...failureOf(error),
    });
    if (givenUp) {
      // What a turn did there may be answered already.
      return state === "working"
        ? store.settle(mention, "failed")
        : letGo(mention);
    }
    const after = soon(FAILED_AGAIN_MS * 2 ** Math.min(attempts, 5));
    await store.again(
      mention.id,
      retryAt !== null && retryAt > after ? retryAt : after,
      true,
    );
  }

  /** The ones being worked on now. */
  const inHand = new Set<Promise<void>>();

  /**
   * Takes up what is due while there is a hand free, waiting for none of it:
   * a model asked about one comment holds up no other. `done` after each.
   */
  async function takeUp(
    stopped: () => boolean,
    done: () => void = () => {},
  ): Promise<void> {
    while (!stopped() && inHand.size < AT_ONCE) {
      const due = await store.due(AT_ONCE - inHand.size);
      if (due.length === 0) return;
      for (const mention of due) {
        const one = step(mention)
          .catch((error: unknown) => failed(mention, error))
          .catch(passFailed)
          .then(() => {
            inHand.delete(one);
            done();
          });
        inHand.add(one);
      }
    }
  }

  const passFailed = (error: unknown) =>
    logger.warn("The pass over calls on GitHub failed", {
      error: String(error),
    });

  async function workOnce(stopped: () => boolean): Promise<void> {
    let ended: boolean;
    do {
      ended = false;
      await takeUp(stopped, () => {
        ended = true;
      });
      if (inHand.size > 0) await Promise.race(inHand);
    } while (ended || inHand.size > 0);
  }

  /**
   * Whether the turn in line may start: its writer may still write to the
   * repository, and what the comment asks for still stands, if that has not
   * begun. Until GitHub said so the turn is held (`writerUnseen`).
   */
  async function confirm(turn: MentionTurnInLine): Promise<void> {
    const { mention, sessionId, first, heard } = turn;
    const work = await workOf(mention);
    if (work === null) {
      return void (await store.withdraw(turn, "repository_off"));
    }
    const { api, slug } = work;
    let words: GitHubWords | null = null;
    if (first) {
      const { source, number, commentId } = mention;
      words = await api.readWords(source, { number, id: commentId });
      if (
        words === null ||
        words.author?.id !== mention.authorId ||
        !(await isCall({ api, store }, mention, words, slug))
      ) {
        return void (await store.withdraw(turn, "gone"));
      }
    }
    const level = await api.permissionOfAccount(mention.authorId);
    if (level !== "admin" && level !== "write") {
      return void (await store.withdraw(turn, "not_writer"));
    }
    if (words !== null) {
      // By which ones there are: one may come as the turn's text is made.
      const said = await saidAfter(work, words, writersOf(api));
      if (tooLate(mention) || heardOf(said) !== heard) {
        return void (await store.withdraw(turn, "again"));
      }
    }
    await store.writerSeen(mention.id, sessionId);
  }

  async function unconfirmedYet(
    turn: MentionTurnInLine,
    error: unknown,
  ): Promise<void> {
    const { turnId, mention, first, queuedAt } = turn;
    logger.warn("A turn a comment asked for waits: GitHub did not answer", {
      mention_id: mention.id,
      ...failureOf(error),
    });
    if (now().getTime() - +queuedAt > CALL_KEPT_MS) {
      // Decided on anew it is late, and its writer hears so.
      await store.withdraw(turn, first ? "again" : "failed");
      unconfirmed.delete(turnId);
      return;
    }
    const tries = (unconfirmed.get(turnId)?.tries ?? 0) + 1;
    const retryAt = error instanceof GitHubCallError ? error.retryAt : null;
    const after = soon(FAILED_AGAIN_MS * 2 ** Math.min(tries - 1, 5));
    unconfirmed.set(turnId, {
      tries,
      at: Math.max(+after, +(retryAt ?? 0)),
    });
  }

  async function confirmOnce(): Promise<void> {
    const due = await store.turnsDue(TURNS_CONFIRMED);
    const inLine = new Set(due.map(({ turnId }) => turnId));
    for (const turnId of unconfirmed.keys()) {
      if (!inLine.has(turnId)) unconfirmed.delete(turnId);
    }
    const ready = due.filter(
      ({ turnId }) => (unconfirmed.get(turnId)?.at ?? 0) <= now().getTime(),
    );
    for (let from = 0; from < ready.length; from += AT_ONCE) {
      await Promise.all(
        ready.slice(from, from + AT_ONCE).map(async (turn) => {
          try {
            await confirm(turn);
            unconfirmed.delete(turn.turnId);
          } catch (error) {
            await unconfirmedYet(turn, error);
          }
        }),
      );
    }
  }

  return {
    workOnce: (stopped: () => boolean = () => false) => workOnce(stopped),
    confirmOnce,
    start: (): Polling & { wake(): void } => {
      const wake = () => works.wake();
      const works = startPolling(
        PASS_EVERY_MS,
        (stopped) => takeUp(stopped, wake),
        passFailed,
      );
      const confirms = startPolling(PASS_EVERY_MS, confirmOnce, passFailed);
      return {
        wake,
        stop: async () => {
          await Promise.all([works.stop(), confirms.stop()]);
          await Promise.all(inHand);
        },
      };
    },
  };
}

/** What is said of a turn that ended with no answer of the agent's. */
const ENDED_REPLY = {
  ended: "no_answer",
  stopped: "stopped",
  refused: "cannot_work",
  failed: "failed",
} as const satisfies Record<string, MentionReply>;

async function itemOf(
  api: Pick<GitHubMentionApi, "readWords">,
  words: GitHubWords,
): Promise<GitHubWords> {
  if (words.source === "item") return words;
  const item = await api.readWords("item", { number: words.number, id: 0 });
  if (item === null) throw new Error("the issue or pull request is gone");
  return item;
}
