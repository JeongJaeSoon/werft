import { expect, test } from "bun:test";
import type { RuntimeConfig, WorkspaceDescriptor } from "@werft-ai/contracts";
import type { RuntimeResumePlan } from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import type { RepositoryGuides } from "./repository-guides.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { unwiredCheckpoints } from "./testing/unwired-checkpoints.ts";
import { WorkerHost } from "./worker-host.ts";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 2,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 2_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const sha = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(20))).toString("hex");
const at = (id: string) => ({
  id,
  url: `https://github.com/acme/${id}.git`,
  branch: "main",
});

/** One turn of a session, and when each repository's guide was taken in it. */
async function taken(scene: {
  workspace: WorkspaceDescriptor;
  /** What the checkout of the session's own repository was made from. */
  cloned?: string;
  /** What the claim's fetch got of the others. */
  fetched?: Record<string, string>;
  plan?: RuntimeResumePlan;
  /** Attached by the agent in the turn, at this commit. */
  attach?: { id: string; commit: string };
  off?: boolean;
}): Promise<unknown[]> {
  const steps: unknown[] = [];
  const gateway = new FakeWorkerGateway();
  const claim = gateway.bootstrapClaim.bind(gateway);
  gateway.bootstrapClaim = async (request) => {
    const given = await claim(request);
    const { project_settings: _, ...config } = given.runtime_config;
    return {
      ...given,
      workspace: structuredClone(scene.workspace),
      registered_skills: [
        { repository_id: "web", path: "skills/web" },
        { repository_id: "docs", path: "skills/docs" },
      ],
      runtime_config: {
        ...config,
        ...(scene.off ? {} : { project_settings: { claude_md: true } }),
      } as RuntimeConfig,
    };
  };
  const guides: RepositoryGuides = {
    take: async ({ id, own, registered }, from) => {
      // A while, as reading a commit takes: nothing may overtake it.
      await Bun.sleep(10);
      // Its own of the two the claim names, and not the other's.
      expect(registered).toEqual([`skills/${id}`]);
      steps.push({ id, own, ...from, reported: gateway.attachReports.length });
    },
    all: () => [],
  };
  const run = new ScriptedRun();
  const { attach } = scene;
  run.onSend = (input) => {
    if (attach !== undefined) {
      gateway.attachOrders = [{ ...at(attach.id), receipt_id: "r-1" }];
    }
    void (async () => {
      while (attach !== undefined && gateway.attachReports.length === 0) {
        await Bun.sleep(1);
      }
      run.push({
        type: "turn.ended",
        turn: {
          isError: false,
          abortedByStop: false,
          budgetExceeded: false,
          engineResult: { outcome: "done" },
          cost: { countRestarted: false, unknown: true },
          inputs: [input.uuid],
        },
      });
    })();
  };
  const { fetched = {} } = scene;
  const worker = new WorkerHost({
    checkpoints: {
      ...unwiredCheckpoints,
      restorePlan: async () => scene.plan ?? { mode: "new" },
    },
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    guides,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    runtimes: {
      launcherFor: () => ({
        start: () => {
          steps.push("started");
          return run;
        },
      }),
    },
    timeouts,
    workspace: {
      ...noWorkspace,
      instructionsCommit: () => scene.cloned ?? null,
      attachRepositories: async ({ descriptor }) => {
        const asked = (descriptor.additional_repositories ?? []).map(
          ({ id }) => id,
        );
        return {
          attached: asked.filter((id) => id in fetched),
          failed: asked.filter((id) => !(id in fetched)),
          commits: new Map(Object.entries(fetched)),
        };
      },
      attachRepository: async () => attach?.commit ?? "",
    },
  });
  gateway.enqueue("hello");
  const summary = await worker.runLoop();
  expect(summary.turns.map(({ status }) => status)).toEqual(["completed"]);
  return steps;
}

const byId = (steps: unknown[]) =>
  [...steps].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

test("every repository a session starts with is read before the engine starts, but one that could not be fetched", async () => {
  const [web, docs] = [sha(), sha()];
  const steps = await taken({
    workspace: {
      repository: at("web"),
      additional_repositories: [at("docs"), at("gone")],
    },
    cloned: web,
    fetched: { docs },
  });
  expect(steps.at(-1)).toBe("started");
  expect(byId(steps.slice(0, -1))).toEqual([
    { id: "docs", own: false, commit: docs, reported: 0 },
    { id: "web", own: true, commit: web, reported: 0 },
  ]);
});

test("a repository attached in a turn is read before the agent is told it is there", async () => {
  const commit = sha();
  const steps = await taken({
    workspace: { repository: null },
    attach: { id: "docs", commit },
  });
  expect(steps).toEqual([
    "started",
    { id: "docs", own: false, commit, reported: 0 },
  ]);
});

test("a resumed session reads its own repository where its checkpoint says", async () => {
  const [pinned, now] = [sha(), sha()];
  const steps = await taken({
    workspace: { repository: at("web") },
    cloned: now,
    plan: { mode: "new", instructionsPin: { commit: pinned } },
  });
  expect(steps).toEqual([
    { id: "web", own: true, commit: pinned, reported: 0 },
    "started",
  ]);
});

test("a session set not to follow its repository's file is given none, at the start or later", async () => {
  const steps = await taken({
    workspace: { repository: at("web"), additional_repositories: [at("docs")] },
    cloned: sha(),
    fetched: { docs: sha() },
    attach: { id: "docs", commit: sha() },
    off: true,
  });
  expect(steps).toEqual(["started"]);
});
