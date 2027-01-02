import { describe, expect, test } from "bun:test";
import { BUDGET_SHORT_EVENT_MESSAGE, type SseEvent } from "@werft-ai/contracts";
import { fakeSecret, whileChecksFail } from "@werft-ai/testkit/secret-shapes";
import {
  type StoredWorkDetail,
  WORK_TEXT_CHARS,
  type WorkPlace,
} from "./ports/work-store.ts";
import { createWorkFinder, WORK_EVENT_COUNT } from "./work-finder.ts";

const PLACE: WorkPlace = {
  workspaceId: "ws",
  agentId: "agent",
  audiences: [],
  viewers: [],
  except: null,
  handsOnFrom: null,
  addressReader: null,
};
const AT = new Date("2026-12-08T01:00:00.000Z");

const workOf = (over: Partial<StoredWorkDetail> = {}): StoredWorkDetail => ({
  id: crypto.randomUUID(),
  cursor: "c",
  kind: "task",
  agent: null,
  title: "deploy the docs",
  state: "in_progress",
  open: false,
  startedAt: AT,
  lastActiveAt: AT,
  askedBy: null,
  routine: false,
  reason: null,
  request: "Deploy them.",
  answer: null,
  firstAnswer: null,
  firstAnswerNotPosted: false,
  answerNotPosted: false,
  waitsFor: [],
  unverified: false,
  addressRequests: [],
  failedCalls: [],
  pullRequests: [],
  link: null,
  sources: [],
  channels: [],
  staysPrivate: false,
  events: { ownerId: "owner", after: "ev_0" },
  wordless: false,
  ...over,
});

const event = (
  n: number,
  kind: string,
  data: unknown,
  extra: Record<string, unknown> = {},
) =>
  ({
    id: `ev_${n}`,
    event: kind,
    data: {
      schema_version: 1,
      session_id: "s",
      turn_id: "1",
      attempt_id: null,
      occurred_at: `at-${n}`,
      data,
      ...extra,
    },
  }) as unknown as SseEvent;
const said = (n: number, text: string, extra = {}) =>
  event(n, "assistant", { type: "assistant", text }, extra);

function world(
  work: StoredWorkDetail,
  events: SseEvent[],
  { page = 100, deleted = [] as string[] } = {},
) {
  const reads: unknown[] = [];
  const finder = createWorkFinder({
    store: {
      search: async () => ({ works: [work], more: false }),
      read: async () => work,
      turnSources: async ({ turnIds }) =>
        new Map(
          turnIds
            .filter((id) => !deleted.includes(id))
            .map((id) => [id, `sources of ${id}`]),
        ),
    },
    events: {
      async readEvents(ownerId, sessionId, { after, limit }) {
        reads.push({ ownerId, sessionId, after });
        const from = events.findIndex(({ id }) => id === after) + 1;
        const items = events.slice(from, from + Math.min(page, limit ?? page));
        return { items, more: from + items.length < events.length } as never;
      },
    },
    consoleOrigin: "https://werft.example",
  });
  return {
    reads,
    steps: async () => (await finder.read(PLACE, work.id))?.steps ?? [],
    finder,
  };
}

describe("createWorkFinder", () => {
  test("a work's steps say what it did, with no tool's input or output and none of the engine's own events", async () => {
    const work = workOf();
    const w = world(work, [
      event(1, "system", { type: "system", cwd: "/workspace" }),
      said(2, "Running the build."),
      event(3, "tool_use", {
        tool_call: { id: "t", name: "Bash", input: { command: "bun x" } },
      }),
      event(4, "tool_result", {
        tool_result: { tool_call_id: "t", is_error: true, text: "output" },
      }),
      event(5, "question", { kind: "permission", input: { path: "/x" } }),
      event(6, "result", { turn: { outcome: "completed", tokens: 10 } }),
      event(7, "status", { phase: "running" }),
      event(8, "error", { message: "It broke." }),
    ]);
    expect(await w.steps()).toEqual([
      { at: "at-2", kind: "said", text: "Running the build." },
      { at: "at-3", kind: "tool", name: "Bash" },
      { at: "at-4", kind: "tool_result", is_error: true },
      { at: "at-5", kind: "question", ask: "permission" },
      { at: "at-6", kind: "turn_end", outcome: "completed" },
      { at: "at-7", kind: "status", phase: "running" },
      { at: "at-8", kind: "error", message: "It broke." },
    ]);
  });

  test("it reads on to the newest events when they come in short pages", async () => {
    const events = Array.from({ length: 45 }, (_, n) => said(n + 1, `${n}`));
    const work = workOf();
    const w = world(work, events, { page: 10 });
    const steps = await w.steps();
    expect(steps).toHaveLength(WORK_EVENT_COUNT);
    expect(w.reads).toEqual(
      ["ev_0", "ev_10", "ev_20"].map((after) => ({
        ownerId: "owner",
        sessionId: work.id,
        after,
      })),
    );
  });

  test("[보안] an answer or an instruction deleted in Slack is withheld, and every word of a work told without them", async () => {
    const events = [
      said(1, "kept", { turn_id: "1" }),
      said(2, "gone", { turn_id: "2" }),
      said(3, "gone too", { turn_id: "3", source_deleted_at: "then" }),
      event(4, "tool_use", { tool_call: { name: "Bash" } }, { turn_id: "2" }),
    ];
    const withheld = (n: number) => ({
      at: `at-${n}`,
      kind: n === 3 ? "assistant" : "said",
      withheld: true,
    });
    const tool = { at: "at-4", kind: "tool", name: "Bash" };
    expect(await world(workOf(), events, { deleted: ["2"] }).steps()).toEqual([
      { at: "at-1", kind: "said", text: "kept" },
      withheld(2),
      withheld(3),
      tool,
    ]);
    expect(await world(workOf({ wordless: true }), events).steps()).toEqual([
      withheld(1),
      withheld(2),
      withheld(3),
      tool,
    ]);
  });

  test("[보안] a work read whole lists the sources of the turns whose words its steps tell, and of no other", async () => {
    const events = [
      said(1, "one", { turn_id: "1" }),
      said(2, "gone", { turn_id: "2" }),
      event(3, "tool_use", { tool_call: { name: "Bash" } }, { turn_id: "3" }),
      event(4, "error", { message: "It broke." }, { turn_id: "4" }),
      said(5, "of no turn", { turn_id: null }),
    ];
    const listed = async (over: Partial<StoredWorkDetail> = {}) => {
      const work = workOf({ sources: ["of the work"], ...over });
      const { finder } = world(work, events, { deleted: ["2"] });
      return (await finder.read(PLACE, work.id))?.sources;
    };
    expect(await listed()).toEqual([
      "of the work",
      "sources of 1",
      "sources of 4",
    ]);
    expect(await listed({ wordless: true })).toEqual(["of the work"]);
  });

  test("[보안] what a call would have cost and what was left of the budget are not told", async () => {
    const steps = await world(workOf(), [
      event(1, "error", {
        message: "It needs $2.87 and $1.10 is left.",
        reserve_cost_usd: "2.870000",
        budget_left_usd: "1.100000",
      }),
    ]).steps();
    expect(steps).toEqual([
      { at: "at-1", kind: "error", message: BUDGET_SHORT_EVENT_MESSAGE },
    ]);
  });

  test("[보안] no piece of a secret is left where a text is cut", async () => {
    const token = fakeSecret("github-pat");
    const over = (chars: number) => `${"x ".repeat(chars / 2 - 5)}${token}`;
    const text = over(WORK_TEXT_CHARS);
    const w = world(
      workOf({ title: text, request: text, answer: text, firstAnswer: text }),
      [said(1, over(500)), event(2, "error", { message: over(500) })],
    );
    const { works } = await w.finder.search(PLACE, {} as never);
    const told = JSON.stringify([works, await w.steps()]);
    expect(told).toContain("x x x");
    expect(told.includes(token.slice(0, 8))).toBe(false);
  });

  test("an answer kept in parts is one step, and a part whose start is not read is still told", async () => {
    const part = (n: number, text: string) =>
      event(n, "assistant", { type: "assistant", text, continues: true });
    const steps = await world(workOf(), [
      part(1, "the end of one"),
      event(2, "tool_use", { tool_call: { name: "Bash" } }),
      said(3, "a start"),
      part(4, "more of it"),
    ]).steps();
    expect(steps).toMatchObject([
      { kind: "said", text: "the end of one" },
      { kind: "tool" },
      { kind: "said", text: "a start" },
    ]);
  });

  test("is told though this thread has no time to check its texts", async () => {
    const w = world(workOf(), [said(1, "Deployed.")]);
    await whileChecksFail(async () => {
      expect((await w.finder.search(PLACE, {} as never)).works).toHaveLength(1);
      expect(await w.steps()).toMatchObject([{ text: "Deployed." }]);
    });
  });

  test("a task is linked to in the console, and a proposal keeps its own link or none", async () => {
    const linkOf = async (work: StoredWorkDetail) =>
      (await world(work, []).finder.search(PLACE, {} as never)).works[0]?.link;
    const task = workOf();
    expect(await linkOf(task)).toBe(
      `https://werft.example/sessions/${task.id}`,
    );
    expect(await linkOf(workOf({ kind: "proposal" }))).toBe(null);
  });
});
