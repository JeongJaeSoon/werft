// Each right a web task is judged by, alone: over the real stores
// (apps/control-host/src/slack/web-tasks.test.ts) one stands behind another.
import { expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import type { AuthorizationPolicy } from "../access-control/index.ts";
import {
  type PendingWebTask,
  type SettledWebTask,
  spawnWebTask,
} from "./web-tasks.ts";

type Decision = Awaited<ReturnType<AuthorizationPolicy["authorize"]>>;

function stage(options: {
  role?: WorkspaceRole | null;
  decision?: Pick<Decision, "outcome"> & { reason_code?: string };
}) {
  const asked: unknown[] = [];
  const settled: SettledWebTask[] = [];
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
    draft: { repository: null },
    sources: null,
    stopped: false,
  } as unknown as PendingWebTask;
  const run = () =>
    spawnWebTask(
      {
        store: {
          pending: async () => task,
          sourceDeleted: async () => false,
          madeSession: async () => null,
          settle: async (_, how) => {
            settled.push(how);
            return true;
          },
          giveUp: async () => false,
        },
        sessions: {
          createSession: async () => {
            made += 1;
            throw new Error("a session was made");
          },
        },
        authorization: {
          authorize: async (input: unknown) => {
            asked.push(input);
            return options.decision as Decision;
          },
        },
        roleOf: async () => options.role ?? null,
        repositoriesOf: async () => [],
        channelReads: {
          standing: async () => {
            throw new Error("the reads were looked at");
          },
        },
        logger: { info: () => {}, warn: () => {} },
      } as Parameters<typeof spawnWebTask>[0],
      task.turnId,
    );
  return { run, asked, settled, made: () => made };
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
