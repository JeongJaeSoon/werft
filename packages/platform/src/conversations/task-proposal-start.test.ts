import { beforeEach, describe, expect, test } from "bun:test";
import type {
  AuthorizationDecision,
  AuthorizationReason,
  AuthorizationRequest,
  AuthorizationSubject,
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  SlackNotice,
  TaskProposalId,
  TaskProposalState,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import type {
  SessionLinkRecord,
  SessionLinkReservation,
} from "../surface/ports/session-link-store.ts";
import type { StartableTaskProposal } from "./ports/task-proposal-store.ts";
import { SOURCE_SET_LIMIT } from "./source-sets.ts";
import {
  type ProposalPresserJudgment,
  type ProposalPressPlace,
  type ProposalStarterWords,
  STARTER_WORDS_LABEL,
  startTaskProposal,
  type TaskProposalPress,
} from "./task-proposal-start.ts";
import type { ThreadOpening } from "./thread-sessions.ts";

// A press of a proposal's [Start]: the presser judged as a spawn_task's
// requester is, the proposal started once, the task opened as a mention's.

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const BINDING = crypto.randomUUID();
const RELEASE = crypto.randomUUID();
const TEAM = "T0OPS";
const CHANNEL = "C0OPS";
const THREAD = "1761300000.000100";
const SOURCE = "1761300000.000200";
const CONNECT = "https://console.example/settings/slack";

type Proposal = StartableTaskProposal & { expired: boolean };

let proposal: Proposal;
let place: ProposalPressPlace | null;
let judgment: ProposalPresserJudgment;
let spawn: AuthorizationDecision;
let held: SessionLinkRecord | null;
let openError: Error | null;
let told: SlackNotice[];
let authorized: AuthorizationRequest[];
let starts: string[];
let reserved: SessionLinkReservation[];
let opened: { caller: unknown; opening: ThreadOpening }[];
let dropped: string[];
let recorded: string[];
/** The starting reply's text as Slack gives it now; null when it cannot. */
let replyNow: string | null;
let reread: { slackUserId: string; ts: string }[];
let closed: string[];
let closeError: Error | null;
let warned: string[];

const presser = () => crypto.randomUUID();
let PRESSER: string;

const subjectOf = (userId: string | undefined): AuthorizationSubject =>
  ({
    principal: {
      kind: "installation",
      id: INSTALL,
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: [],
    },
    ...(userId === undefined
      ? {}
      : {
          actor_user_id: userId,
          linked_account: { id: crypto.randomUUID(), revision: 1 },
        }),
    surface: {
      kind: "slack",
      channel_id: CHANNEL,
      agent_id: AGENT,
      ceiling: { actions: [], disclosure: "full" },
    },
  }) as unknown as AuthorizationSubject;

const allow = { outcome: "allow" } as AuthorizationDecision;
const deny = (reason: AuthorizationReason) =>
  ({ outcome: "deny", reason_code: reason }) as AuthorizationDecision;

const press = (over: Partial<TaskProposalPress> = {}): TaskProposalPress => ({
  proposalId: proposal.proposalId,
  agentId: AGENT,
  workspaceId: WORKSPACE,
  teamId: TEAM,
  slackUserId: "U0PRESSER",
  channelId: CHANNEL,
  threadTs: THREAD,
  ...over,
});

function linkOf(input: SessionLinkReservation): SessionLinkRecord {
  return {
    ...input,
    id: crypto.randomUUID(),
    sessionId: null,
    revokedAt: null,
  };
}

const run = (input = press(), words?: ProposalStarterWords) =>
  startTaskProposal(
    {
      store: {
        startable: async () => ({ ...proposal }),
        async startAtomic({ starter, replyTs }) {
          starts.push(starter);
          if (proposal.state === "started") {
            return { outcome: "already_started" };
          }
          if (proposal.state !== "open") return { outcome: "unavailable" };
          if (proposal.expired) return { outcome: "expired" };
          proposal.state = "started";
          proposal.startedByUserId = starter;
          proposal.startReplyTs = replyTs ?? null;
          return { outcome: "started", ...proposal };
        },
        async expireOnPress() {
          if (proposal.state !== "open") return false;
          proposal.state = "expired";
          return true;
        },
        async recordSession({ sessionId }) {
          if (proposal.state !== "started" || proposal.startedSessionId) {
            return false;
          }
          proposal.startedSessionId = sessionId;
          recorded.push(sessionId);
          return true;
        },
      },
      links: { find: async () => held },
      threads: {
        async reserveLink(input) {
          reserved.push(input);
          held ??= linkOf(input);
          return held;
        },
        async open(caller, link, opening) {
          opened.push({ caller, opening });
          if (openError !== null) throw openError;
          const sessionId = crypto.randomUUID();
          link.sessionId = sessionId;
          return sessionId;
        },
      },
      tasks: {
        async dropUnopenedLink(link) {
          dropped.push(link.id);
          held = null;
        },
      },
      authorization: {
        async authorize(request) {
          authorized.push(request);
          return spawn;
        },
      },
      placeOf: async () => place,
      judgePresser: async () => judgment,
      async tellPresser(_press, notice) {
        told.push(notice);
      },
      async readStarterReply(by, ts) {
        reread.push({ slackUserId: by.slackUserId, ts });
        return replyNow;
      },
      messages: {
        async closeStarted({ turnId, agentId }) {
          expect(agentId).toBe(AGENT);
          closed.push(turnId);
          if (closeError !== null) throw closeError;
        },
      },
      connectUrl: CONNECT,
      logger: {
        info() {},
        warn(message) {
          warned.push(message);
        },
      },
    },
    input,
    words,
  );

beforeEach(() => {
  PRESSER = presser();
  proposal = {
    proposalId: crypto.randomUUID() as TaskProposalId,
    workspaceId: WORKSPACE,
    agentId: AGENT,
    conversationId: crypto.randomUUID() as ConversationId,
    topicId: crypto.randomUUID() as ConversationTopicId,
    turnId: crypto.randomUUID() as ConversationTurnId,
    draft: {
      goal: "find why the nightly build fails",
      doneWhen: "the cause is written up in the thread",
      repository: null,
    },
    state: "open" as TaskProposalState,
    expired: false,
    startedByUserId: null,
    startedSessionId: null,
    startReplyTs: null,
    sourceTs: SOURCE,
    sources: {
      direct: [{ team_id: TEAM, channel_id: CHANNEL, ts: SOURCE }],
      inherited: [],
    },
    sourcesOverflow: false,
    releaseId: RELEASE,
    thread: {
      installationId: INSTALL,
      surfaceBindingId: BINDING,
      teamId: TEAM,
      channelId: CHANNEL,
      threadTs: THREAD,
    },
    shareScope: null,
  };
  place = {
    rollout: "on",
    mode: "on",
    listen: "free",
    lifecycleStop: null,
  };
  judgment = { status: "allowed", subject: subjectOf(PRESSER) };
  spawn = allow;
  held = null;
  openError = null;
  told = [];
  authorized = [];
  starts = [];
  reserved = [];
  opened = [];
  dropped = [];
  recorded = [];
  replyNow = null;
  reread = [];
  closed = [];
  closeError = null;
  warned = [];
});

describe("a press of a proposal's [Start]", () => {
  test("starts it for the presser, judged on task.spawn, and opens one task of its draft from its source message", async () => {
    expect(await run()).toBe("started");
    expect(authorized.map((r) => [r.action, r.resource])).toEqual([
      [
        "task.spawn",
        {
          kind: "conversation",
          id: proposal.conversationId,
          owner_scope: WORKSPACE,
        },
      ],
    ]);
    expect(starts).toEqual([PRESSER]);
    expect(reserved).toEqual([
      {
        workspaceId: WORKSPACE,
        installationId: INSTALL,
        surfaceBindingId: BINDING,
        surfaceRef: `${CHANNEL}:${THREAD}`,
        channelId: CHANNEL,
        threadId: THREAD,
        openedByTs: SOURCE,
        agentId: AGENT,
        releaseId: RELEASE,
        createdBy: PRESSER,
      },
    ]);
    expect(opened).toHaveLength(1);
    const { caller, opening } = opened[0] as (typeof opened)[number];
    expect((caller as { actor: { userId: string } }).actor.userId).toBe(
      PRESSER,
    );
    expect(opening).toMatchObject({
      message: proposal.draft.goal,
      parent: { conversationId: proposal.conversationId },
      origin: {
        surface: "slack",
        ref: { team_id: TEAM, channel_id: CHANNEL, ts: SOURCE },
        intake: {
          topic: { topicId: proposal.topicId, engagement: "proactive" },
          sources: proposal.sources,
        },
      },
      task: {
        requestText: proposal.draft.goal,
        interpretation: {
          goal: proposal.draft.goal,
          doneWhen: proposal.draft.doneWhen,
        },
      },
    });
    expect(recorded).toEqual([proposal.startedSessionId as string]);
    expect(told).toEqual([]);
  });

  test("a private channel's task is its members'", async () => {
    proposal.shareScope = "private_channel";
    await run();
    expect(opened[0]?.opening.shareScope).toBe("private_channel");
  });

  test.each([
    [
      "no linked account",
      "unlinked",
      { message: "taskConnect", link_url: CONNECT },
    ],
    [
      "a channel that lets no one ask",
      "surface_ceiling",
      { message: "taskChannel" },
    ],
    [
      "a private channel's member check",
      "not_channel_member",
      { message: "taskNoRight" },
    ],
  ] as const)(
    "a presser refused as their mention would be (%s) starts nothing and is told why alone",
    async (_name, reason, notice) => {
      judgment = { status: "refused", reason };
      expect(await run()).toBe("refused");
      expect(authorized).toEqual([]);
      expect(starts).toEqual([]);
      expect(opened).toEqual([]);
      expect(told).toEqual([notice]);
      expect(proposal.state).toBe("open");
    },
  );

  test("a presser without task.spawn starts nothing and is told so, the proposal left open", async () => {
    spawn = deny("role");
    expect(await run()).toBe("refused");
    expect(starts).toEqual([]);
    expect(opened).toEqual([]);
    expect(told).toEqual([{ message: "taskNoRight" }]);
    expect(proposal.state).toBe("open");
  });

  test("a press the app or channel no longer takes starts nothing and tells nothing more", async () => {
    judgment = { status: "dropped" };
    expect(await run()).toBe("unavailable");
    expect(starts).toEqual([]);
    expect(told).toEqual([]);
  });

  test("a second press, at once or later, is already_started and opens no second task", async () => {
    const results = await Promise.all([run(), run()]);
    expect(results.sort()).toEqual(["already_started", "started"]);
    expect(opened).toHaveLength(1);
    expect(await run(press())).toBe("already_started");
    expect(opened).toHaveLength(1);
  });

  test("a press the store finds past the expiry is expired, and opens nothing", async () => {
    proposal.expired = true;
    expect(await run()).toBe("expired");
    expect(reserved).toEqual([]);
    expect(opened).toEqual([]);
  });

  test("where the channel listens to nothing the press expires the proposal and starts nothing", async () => {
    if (place !== null) place.listen = "off";
    expect(await run()).toBe("expired");
    expect(proposal.state).toBe("expired");
    expect(authorized).toEqual([]);
    expect(starts).toEqual([]);
    expect(await run()).toBe("expired");
  });

  const on: ProposalPressPlace = {
    rollout: "on",
    mode: "on",
    listen: "free",
    lifecycleStop: null,
  };
  test.each([
    ["the channel's binding gone", null],
    ["the rollout not on", { ...on, rollout: "shadow" }],
    ["the bot out of the channel", { ...on, lifecycleStop: "bot_removed" }],
    ["the channel switched off", { ...on, mode: "off" }],
  ] as [string, ProposalPressPlace | null][])(
    "with %s the press is unavailable and the proposal stays open",
    async (_name, set) => {
      place = set;
      expect(await run()).toBe("unavailable");
      expect(starts).toEqual([]);
      expect(proposal.state).toBe("open");
    },
  );

  test.each([
    ["another channel", { channelId: "C0ELSE" }],
    ["another thread", { threadTs: "1761300000.000900" }],
    ["another team", { teamId: "T0ELSE" }],
    ["another workspace", { workspaceId: crypto.randomUUID() }],
  ])(
    "a press from %s than the proposal's starts nothing",
    async (_name, over) => {
      expect(await run(press(over))).toBe("unavailable");
      expect(starts).toEqual([]);
    },
  );

  test("a thread whose work another message opened since starts nothing", async () => {
    held = linkOf({
      workspaceId: WORKSPACE,
      installationId: INSTALL,
      surfaceBindingId: BINDING,
      surfaceRef: `${CHANNEL}:${THREAD}`,
      channelId: CHANNEL,
      threadId: THREAD,
      openedByTs: "1761300000.000500",
      agentId: AGENT,
      releaseId: RELEASE,
      createdBy: null,
    });
    expect(await run()).toBe("unavailable");
    expect(starts).toEqual([]);
  });

  test("a final session refusal takes the link back and tells the presser, the proposal started", async () => {
    openError = new SessionServiceError("GITHUB_REFUSED", "no access");
    expect(await run()).toBe("started");
    expect(dropped).toHaveLength(1);
    expect(told).toEqual([{ message: "taskRepository" }]);
    expect(recorded).toEqual([]);
  });

  test("a refusal waiting may clear tells its starter alone to press again; their next press opens the task, anyone else's is already_started", async () => {
    openError = new SessionServiceError("BACKEND_UNAVAILABLE", "busy");
    expect(await run()).toBe("started");
    expect(told).toEqual([{ message: "proposalStartUnfinished" }]);
    expect(proposal.state).toBe("started");
    expect(dropped).toEqual([]);
    expect(recorded).toEqual([]);

    openError = null;
    judgment = { status: "allowed", subject: subjectOf(presser()) };
    expect(await run()).toBe("already_started");
    expect(opened).toHaveLength(1);
    expect(told).toHaveLength(1);

    judgment = { status: "allowed", subject: subjectOf(PRESSER) };
    expect(await run()).toBe("started");
    expect(opened).toHaveLength(2);
    expect(recorded).toHaveLength(1);
    expect(await run()).toBe("already_started");
    // Started by a press, not a reply: nothing to read again.
    expect(reread).toEqual([]);
  });

  test("an error that is no session refusal is thrown, the proposal started for its starter's next press", async () => {
    openError = new Error("store down");
    await expect(run()).rejects.toThrow("store down");
    expect(told).toEqual([]);
    expect(proposal.state).toBe("started");
  });

  test("a session made before the stop is the task: the starter's next press writes it and opens none", async () => {
    held = linkOf({
      workspaceId: WORKSPACE,
      installationId: INSTALL,
      surfaceBindingId: BINDING,
      surfaceRef: `${CHANNEL}:${THREAD}`,
      channelId: CHANNEL,
      threadId: THREAD,
      openedByTs: SOURCE,
      agentId: AGENT,
      releaseId: RELEASE,
      createdBy: PRESSER,
    });
    const made = crypto.randomUUID();
    held.sessionId = made;
    proposal.state = "started";
    proposal.startedByUserId = PRESSER;
    expect(await run()).toBe("started");
    expect(opened).toEqual([]);
    expect(recorded).toEqual([made]);
  });

  test("a start whose session opened closes the proposal's post once; a second press, at once or later, closes nothing more", async () => {
    const results = await Promise.all([run(), run()]);
    expect(results.sort()).toEqual(["already_started", "started"]);
    expect(closed).toEqual([proposal.turnId]);
    expect(await run()).toBe("already_started");
    expect(closed).toEqual([proposal.turnId]);
    expect(warned).toEqual([]);
  });

  test.each([
    [
      "refused",
      () => {
        judgment = { status: "refused", reason: "unlinked" };
      },
    ],
    [
      "expired",
      () => {
        proposal.expired = true;
      },
    ],
    [
      "expired",
      () => {
        if (place !== null) place.listen = "off";
      },
    ],
    [
      "unavailable",
      () => {
        judgment = { status: "dropped" };
      },
    ],
    [
      "already_started",
      () => {
        proposal.state = "started";
        proposal.startedByUserId = presser();
      },
    ],
  ] as const)("a press that is %s closes no post", async (result, set) => {
    set();
    expect(await run()).toBe(result);
    expect(closed).toEqual([]);
  });

  test("a start whose session did not open keeps the post's [Start] for its starter; their press that opens it closes the post", async () => {
    openError = new SessionServiceError("BACKEND_UNAVAILABLE", "busy");
    expect(await run()).toBe("started");
    expect(closed).toEqual([]);

    openError = null;
    expect(await run()).toBe("started");
    expect(closed).toEqual([proposal.turnId]);
  });

  test("a start whose session opened is started even when its post cannot be closed", async () => {
    closeError = new Error("not_posted");
    expect(await run()).toBe("started");
    expect(recorded).toEqual([proposal.startedSessionId as string]);
    expect(closed).toEqual([proposal.turnId]);
    expect(warned).toEqual(["Started task proposal's post not closed"]);
    expect(told).toEqual([]);
  });

  test("what no task could open with starts nothing", async () => {
    proposal.sourcesOverflow = true;
    expect(await run()).toBe("unavailable");
    proposal.sourcesOverflow = false;
    proposal.releaseId = null;
    expect(await run()).toBe("unavailable");
    expect(starts).toEqual([]);
  });
});

describe("a reply read as starting the proposal", () => {
  const REPLY = "1761300000.000300";
  const words = { text: "go ahead, check the cache too", ts: REPLY };

  test("its text follows the draft in the task's first turn, and its place joins the task's sources", async () => {
    expect(await run(press(), words)).toBe("started");
    expect(starts).toEqual([PRESSER]);
    const message = `${proposal.draft.goal}\n\n${STARTER_WORDS_LABEL}\n${words.text}`;
    expect(opened[0]?.opening).toMatchObject({
      message,
      origin: {
        intake: {
          sources: {
            direct: [
              { team_id: TEAM, channel_id: CHANNEL, ts: SOURCE },
              { team_id: TEAM, channel_id: CHANNEL, ts: REPLY },
            ],
            inherited: [],
          },
        },
      },
      task: {
        requestText: message,
        interpretation: {
          goal: proposal.draft.goal,
          doneWhen: proposal.draft.doneWhen,
        },
      },
    });
  });

  test("its starter's next press after a refusal waiting may clear reads the reply again from Slack, and the task's first turn carries it as it is now", async () => {
    openError = new SessionServiceError("BACKEND_UNAVAILABLE", "busy");
    expect(await run(press(), words)).toBe("started");
    expect(proposal.startReplyTs).toBe(REPLY);
    expect(reread).toEqual([]);
    expect(told).toEqual([{ message: "proposalStartUnfinished" }]);

    openError = null;
    replyNow = "go ahead, check the cache and the lockfile too";
    expect(await run(press())).toBe("started");
    expect(reread).toEqual([{ slackUserId: "U0PRESSER", ts: REPLY }]);
    const message = `${proposal.draft.goal}\n\n${STARTER_WORDS_LABEL}\n${replyNow}`;
    expect(opened).toHaveLength(2);
    expect(opened[1]?.opening).toMatchObject({
      message,
      origin: {
        intake: {
          sources: {
            direct: [
              { team_id: TEAM, channel_id: CHANNEL, ts: SOURCE },
              { team_id: TEAM, channel_id: CHANNEL, ts: REPLY },
            ],
          },
        },
      },
      task: { requestText: message },
    });
    expect(told).toEqual([{ message: "proposalStartUnfinished" }]);
    expect(recorded).toHaveLength(1);
  });

  test("a reply that cannot be read again opens the draft alone, and its starter alone is told the words were left out", async () => {
    openError = new SessionServiceError("BACKEND_UNAVAILABLE", "busy");
    expect(await run(press(), words)).toBe("started");

    openError = null;
    replyNow = null;
    expect(await run(press())).toBe("started");
    expect(reread).toEqual([{ slackUserId: "U0PRESSER", ts: REPLY }]);
    expect(opened[1]?.opening).toMatchObject({
      message: proposal.draft.goal,
      origin: {
        intake: {
          sources: {
            direct: [{ team_id: TEAM, channel_id: CHANNEL, ts: SOURCE }],
          },
        },
      },
    });
    expect(told).toEqual([
      { message: "proposalStartUnfinished" },
      { message: "proposalStartWordsUnread" },
    ]);
    expect(recorded).toHaveLength(1);
  });

  test("one whose place would overflow the task's sources starts nothing", async () => {
    proposal.sources = {
      direct: Array.from({ length: SOURCE_SET_LIMIT }, (_, i) => ({
        team_id: TEAM,
        channel_id: CHANNEL,
        ts: `1761200000.${String(i).padStart(6, "0")}`,
      })),
      inherited: [],
    };
    expect(await run(press(), words)).toBe("unavailable");
    expect(starts).toEqual([]);
    expect(opened).toEqual([]);
  });
});
