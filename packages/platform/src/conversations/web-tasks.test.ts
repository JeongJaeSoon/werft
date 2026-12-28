// Each right a web task is judged by, alone: over the real stores
// (apps/control-host/src/slack/web-tasks.test.ts) one stands behind another.
import { expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import type { AuthorizationPolicy } from "../access-control/index.ts";
import type { ChannelReadGate } from "./channel-read-gate.ts";
import type { WebTaskDrafted } from "./web-task-drafts.ts";
import {
  type PendingWebTask,
  type SettledWebTask,
  spawnWebTask,
} from "./web-tasks.ts";

type Decision = Awaited<ReturnType<AuthorizationPolicy["authorize"]>>;

const SESSION = "019a0000-0000-7000-8000-0000000000e1";
const SOURCES = {
  direct: [{ team_id: "T1", channel_id: "C1", ts: "1700.0001" }],
  inherited: [],
};
const STANDINGS = [
  { kind: "slack_user", teamId: "T1", id: "U1", standing: "member" },
];
const DRAFT = "Fix it.\n\nIt is fixed.";
const MAY = { role: "member", decision: { outcome: "allow" } } as const;
const OPEN = {
  open: true,
  elsewhere: false,
  channels: [],
  found: null,
} as unknown as Standing;

type Standing = Awaited<ReturnType<ChannelReadGate["standing"]>>;

function stage(options: {
  role?: WorkspaceRole | null;
  decision?: Pick<Decision, "outcome"> & { reason_code?: string };
  drafted?: Partial<WebTaskDrafted>;
  readsItsMemory?: boolean;
  standing?: Standing;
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
    inputId: "input",
    requesterUserId: "person",
    requestText: "read it",
    fileIds: ["f1"],
    releaseId: "release",
    draft: { goal: "Fix it.", doneWhen: "It is fixed.", repository: "repo" },
    sources: null,
    sawTheirsAlone: false,
    drafted: options.drafted
      ? { shown: null, sources: SOURCES, readIn: [], ...options.drafted }
      : null,
    stopped: false,
  } as unknown as PendingWebTask;
  const run = () =>
    spawnWebTask(
      {
        store: {
          pending: async () => task,
          sourceDeleted: async () => false,
          madeSession: async () => null,
          settle: async (_: unknown, how: SettledWebTask) => {
            settled.push(how);
            return true;
          },
          offerDraft: async (_: unknown, draft: (typeof offered)[number]) => {
            offered.push(draft);
          },
          readsItsMemory: async () => options.readsItsMemory ?? true,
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
            return options.decision as Decision;
          },
        },
        roleOf: async () => options.role ?? null,
        repositoriesOf: async () => [
          { id: "repo", repo: { owner: "acme", name: "shop" } },
        ],
        channelReads: { standing: async () => options.standing },
        carriedAuthors: async () => STANDINGS,
        logger: { info: () => {}, warn: () => {} },
      } as unknown as Parameters<typeof spawnWebTask>[0],
      task.turnId,
    );
  return { run, asked, settled, offered, opened, made: () => made };
}

const NO_RIGHT = { effect: "refused", refused: "no_right" } as const;

test("[보안] a person with no role in the workspace is not judged, and no session is made", async () => {
  const { run, asked, settled, made } = stage({ role: null });
  expect(await run()).toBe("refused");
  expect(asked).toEqual([]);
  expect(settled).toEqual([NO_RIGHT]);
  expect(made()).toBe(0);
});

test("[보안] a person the policy denies the task gets no session, judged as signed in to the console", async () => {
  const { run, asked, settled, made } = stage({
    role: "member",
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
    role: "member",
    decision: { outcome: "deny", reason_code: "error" },
  });
  await expect(run()).rejects.toThrow("could not be judged");
  expect(settled).toEqual([]);
});

test("an unclear task is shown to its person as a draft first, and nothing starts", async () => {
  const { run, offered, settled, made } = stage({ ...MAY, drafted: {} });
  expect(await run()).toBe("offered");
  expect(offered).toEqual([{ body: DRAFT, repository: "acme/shop" }]);
  expect(settled).toEqual([]);
  expect(made()).toBe(0);
});

test("a draft its person has not started stays where it is", async () => {
  const { run, offered, settled, made } = stage({
    ...MAY,
    drafted: { shown: { body: DRAFT, acceptedBody: null } },
  });
  expect(await run()).toBe("offered");
  expect(offered).toEqual([]);
  expect(settled).toEqual([]);
  expect(made()).toBe(0);
});

test("the text its person accepted is the session's message letter for letter, and its sources go with it", async () => {
  const text = "  Fix it.\r\n\nAnd tell me. \n";
  const { run, opened } = stage({
    ...MAY,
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
        sources: SOURCES,
        restsOn: SOURCES,
        standings: STANDINGS,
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
      const { run, offered, settled, made } = stage({ ...MAY, ...options });
      expect(await run()).toBe("refused");
      expect(offered).toEqual([]);
      expect(settled).toEqual([{ effect: "refused", refused: "unclear" }]);
      expect(made()).toBe(0);
    });
  }
}
