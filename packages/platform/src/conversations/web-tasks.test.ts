// Each right a web task is judged by, alone: over the real stores
// (apps/control-host/src/slack/web-tasks.test.ts) one stands behind another.
import { describe, expect, test } from "bun:test";
import {
  type AuthorizationPolicy,
  callerFor,
} from "../access-control/index.ts";
import type { ChannelReadGate } from "./channel-read-gate.ts";
import type { AnswerHeld } from "./ports/talk-fold-store.ts";
import { type TalkTold, THREAD_SOURCES } from "./talk-told.ts";
import type { WebTaskDrafted } from "./web-task-drafts.ts";
import {
  type PendingWebTask,
  type SettledWebTask,
  spawnWebTask,
} from "./web-tasks.ts";

type Decision = Awaited<ReturnType<AuthorizationPolicy["authorize"]>>;
type Standing = Awaited<ReturnType<ChannelReadGate["standing"]>>;

const SESSION = "019a0000-0000-7000-8000-0000000000e1";
const SOURCES = {
  direct: [{ team_id: "T1", channel_id: "C1", ts: "1700.0001" }],
  inherited: [],
};
const STANDINGS = [
  { kind: "slack_user", teamId: "T1", id: "U1", standing: "member" },
];
const DRAFT = "Fix it.\n\nIt is fixed.";
const ALLOW = { outcome: "allow" } as const;
const OPEN = {
  open: true,
  elsewhere: false,
  channels: [],
  found: null,
} as unknown as Standing;

/** `count` posts of another channel. */
const posts = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    inputId: null,
    place: { teamId: "T1", channelId: "C9", ts: `1700.${1_000 + at}` },
  }));
const TOLD: TalkTold = {
  sources: { direct: [], inherited: posts(1), overflow: false },
  notes: false,
  readIn: [],
};

function stage(options: {
  /** The person may no longer write to the agent. */
  gone?: boolean;
  decision?: Pick<Decision, "outcome"> & { reason_code?: string };
  drafted?: Partial<WebTaskDrafted>;
  readsItsMemory?: boolean;
  standing?: Standing;
  told?: TalkTold | null;
  /** What each answer of the talk before it held. */
  said?: readonly AnswerHeld[];
  opens?: boolean;
}) {
  const asked: unknown[] = [];
  const settled: SettledWebTask[] = [];
  const offered: { body: string; repository: string | null }[] = [];
  const opened: Record<string, unknown>[] = [];
  let made = 0;
  const task = {
    turnId: "turn",
    workspaceId: "workspace",
    agentId: "agent",
    conversationId: "dm",
    conversationKind: "dm",
    topicId: "talk",
    inputId: "input",
    requesterUserId: "person",
    webSessionId: null,
    fileIds: ["f1"],
    traceContext: null,
    timeZone: null,
    releaseId: "release",
    draft: { goal: "Fix it.", doneWhen: "It is fixed.", repository: "repo" },
    sources: null,
    drafted: options.drafted
      ? { shown: null, sources: SOURCES, readIn: [], ...options.drafted }
      : null,
    stopped: false,
  } as unknown as PendingWebTask;
  const readsItsMemory = async () => options.readsItsMemory ?? true;
  const run = () =>
    spawnWebTask(
      {
        store: {
          pendingTask: async () => task,
          sourceDeleted: async () => false,
          madeSession: async () => null,
          request: async () => ({ text: "go on with that" }),
          settleTask: async (_: unknown, how: SettledWebTask) => {
            settled.push(how);
            return true;
          },
          offerDraft: async (_: unknown, draft: (typeof offered)[number]) => {
            offered.push(draft);
          },
          readsItsMemory,
          giveUp: async () => false,
        },
        sessions: {
          createSession: async (_: unknown, request: never) => {
            made += 1;
            if (!options.opens) throw new Error("a session was made");
            opened.push(request);
            return { session_id: SESSION };
          },
        },
        authorization: {
          authorize: async (input: unknown) => {
            asked.push(input);
            return (options.decision ?? ALLOW) as Decision;
          },
        },
        requester: async () =>
          options.gone
            ? "requester_not_allowed"
            : callerFor(
                {
                  kind: "user",
                  id: "person",
                  workspace_id: "workspace",
                  role: "member",
                  scopes: [],
                },
                { kind: "web" },
                "request",
              ),
        repositoriesOf: async () => [
          { id: "repo", repo: { owner: "acme", name: "shop" } },
        ],
        channelReads: { standing: async () => options.standing ?? OPEN },
        talkBefore: async () => ({
          text: "the talk before",
          sources: [],
          posts: posts(1),
          said: options.said ?? [],
        }),
        talk: {
          told: async () => (options.told === undefined ? TOLD : options.told),
          readsItsMemory,
        },
        carriedAuthors: async () => STANDINGS,
        logger: { info: () => {}, warn: () => {} },
      } as unknown as Parameters<typeof spawnWebTask>[0],
      task.turnId,
    );
  return { run, asked, settled, offered, opened, made: () => made };
}

const NO_RIGHT = { effect: "refused", refused: "no_right" } as const;

test("[보안] a person who may no longer write to the agent is not judged, and no session is made", async () => {
  const { run, asked, settled, made } = stage({ gone: true });
  expect(await run()).toBe("refused");
  expect(asked).toEqual([]);
  expect(settled).toEqual([NO_RIGHT]);
  expect(made()).toBe(0);
});

test("[보안] a person the policy denies the task gets no session, judged as signed in to the console", async () => {
  const { run, asked, settled, made } = stage({
    decision: { outcome: "deny", reason_code: "no_grant" },
  });
  expect(await run()).toBe("refused");
  expect(asked).toMatchObject([
    {
      action: "task.spawn",
      subject: {
        principal: { kind: "user", id: "person", role: "member" },
        surface: { kind: "web" },
      },
      resource: { kind: "conversation", id: "dm", owner_scope: "workspace" },
    },
  ]);
  expect(settled).toEqual([NO_RIGHT]);
  expect(made()).toBe(0);
});

test("a right that could not be judged now is asked again, not refused", async () => {
  const { run, settled } = stage({
    decision: { outcome: "deny", reason_code: "error" },
  });
  await expect(run()).rejects.toThrow("could not be judged");
  expect(settled).toEqual([]);
});

describe("work the talk opens", () => {
  const first = async (options: Parameters<typeof stage>[0]) => {
    const { run, opened } = stage({ ...options, opens: true });
    expect(await run()).toBe("opened");
    return opened[0] as {
      body: { message: string };
      readBefore: {
        sources: { inherited: { channel_id: string }[] };
        talkBefore?: { text: string };
      };
      staysPrivate?: true;
    };
  };

  test("starts with the request, how the agent read it, and the talk before it, naming what they came from", async () => {
    const { body, readBefore, staysPrivate } = await first({});
    expect(body.message).toStartWith("go on with that\n\n");
    expect(body.message).toContain("Fix it.");
    // Beside its message, with the posts it is of.
    expect(body.message).not.toContain("the talk before");
    expect(readBefore.talkBefore).toMatchObject({
      text: "the talk before",
      direct: [{ channel_id: "C9" }],
    });
    expect(readBefore.sources.inherited).toMatchObject([{ channel_id: "C9" }]);
    expect(staysPrivate).toBeUndefined();
  });

  test("[보안] stays its person's own once the agent's notes of the talk were read for it", async () => {
    const { body, staysPrivate } = await first({
      told: { ...TOLD, notes: true },
    });
    expect(body.message).toContain("Fix it.");
    expect(staysPrivate).toBe(true);
  });

  test.each<[string, AnswerHeld, true | undefined]>([
    ["held the notes", { sources: [], notes: true }, true],
    ["held a post it does not name", { sources: posts(2), notes: false }, true],
    ["held what it names", { sources: posts(1), notes: false }, undefined],
  ])(
    "[보안] is its person's own by what an answer in the talk before it %s",
    async (_, held, own) => {
      const { readBefore, staysPrivate } = await first({ said: [held] });
      expect(readBefore.talkBefore?.text).toBe("the talk before");
      expect(staysPrivate).toBe(own);
    },
  );

  const sources = (over: Partial<TalkTold["sources"]>) => ({
    ...TOLD,
    sources: { ...TOLD.sources, ...over },
  });
  test.each<[string, Parameters<typeof stage>[0]]>([
    ["what its turn held was not kept", { told: null }],
    [
      "not all of what its turn held is named",
      { told: sources({ overflow: true }) },
    ],
    [
      "more came along than a thread starts with",
      { told: sources({ inherited: posts(THREAD_SOURCES + 1) }) },
    ],
    [
      "a channel read for it may no longer be told",
      { standing: { ...OPEN, open: false } as never },
    ],
    ["it would not read the same memory for itself", { readsItsMemory: false }],
  ])(
    "[보안] starts with the person's own words alone where %s",
    async (_, options) => {
      const { body, readBefore } = await first(options);
      expect(body.message).toBe("go on with that");
      expect(readBefore).not.toHaveProperty("talkBefore");
      expect(readBefore.sources.inherited).toEqual([]);
    },
  );

  test("goes on with as many sources as a thread starts with", async () => {
    const { body } = await first({
      told: sources({ inherited: posts(THREAD_SOURCES) }),
    });
    expect(body.message).toContain("Fix it.");
  });
});

test("an unclear task is shown to its person as a draft first, and nothing starts", async () => {
  const { run, offered, settled, made } = stage({ drafted: {} });
  expect(await run()).toBe("offered");
  expect(offered).toEqual([{ body: DRAFT, repository: "acme/shop" }]);
  expect(settled).toEqual([]);
  expect(made()).toBe(0);
});

test("the text its person accepted is the session's message letter for letter, and its sources and its turn's go with it", async () => {
  const text = "  Fix it.\r\n\nAnd tell me. \n";
  const both = {
    direct: SOURCES.direct,
    inherited: [{ team_id: "T1", channel_id: "C9", ts: "1700.1000" }],
  };
  const { run, opened } = stage({
    opens: true,
    drafted: {
      shown: { body: DRAFT, acceptedBody: text },
      readIn: ["read"] as never,
    },
    standing: { ...OPEN, elsewhere: true, channels: ["C2"] } as never,
  });
  expect(await run()).toBe("opened");
  expect(opened).toMatchObject([
    {
      body: { message: text, repository_id: "repo" },
      titleFrom: text,
      readBefore: {
        sources: both,
        restsOn: both,
        standings: STANDINGS,
        // The agent's words of the talk, which it heard until now.
        talkBefore: { text: "", direct: [], heard_until: expect.any(String) },
      },
      closedToGuests: { channels: ["C2"] },
    },
  ]);
});

for (const shown of [null, { body: DRAFT, acceptedBody: DRAFT }]) {
  const when = shown === null ? "shown" : "started";
  const refusals: [string, Parameters<typeof stage>[0]][] = [
    [
      "its sources are more than a session is told of",
      { drafted: { shown, sources: { ...SOURCES, overflow: true } } },
    ],
    [
      "a channel read for it may no longer be told",
      {
        drafted: { shown, readIn: ["read"] as never },
        standing: { ...OPEN, open: false } as never,
      },
    ],
    [
      "a new session would not read the same for itself",
      { drafted: { shown }, readsItsMemory: false },
    ],
  ];
  for (const [why, options] of refusals) {
    test(`a draft is not ${when} where ${why}: its person is asked to say it`, async () => {
      const { run, offered, settled, made } = stage(options);
      expect(await run()).toBe("refused");
      expect(offered).toEqual([]);
      expect(settled).toEqual([{ effect: "refused", refused: "unclear" }]);
      expect(made()).toBe(0);
    });
  }
}
