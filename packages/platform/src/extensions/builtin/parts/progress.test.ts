import { describe, expect, test } from "bun:test";
import {
  PROGRESS_STEP_TITLE_MAX,
  PROGRESS_STEPS_MAX,
  PROGRESS_TEXT_MAX,
  type ProgressNoteText,
  WERFT_PROGRESS_TOOL,
} from "@werft-ai/contracts";
import { REDACTED } from "@werft-ai/system";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import { type ProgressCall, progressPart } from "./progress.ts";

const CALL = { sessionId: "session-1", attemptId: "att-1", requestId: "req-1" };
const step = (title: string) => [{ title, state: "now" }];

function world(running = true) {
  const written: [ProgressCall, ProgressNoteText][] = [];
  const [tool] =
    progressPart({
      write: async (call, note) => {
        if (running) written.push([call, note]);
        return running;
      },
    }).tools ?? [];
  if (tool === undefined) throw new Error("no tool");
  return { tool, written, write: (args: object) => tool.call(args, CALL) };
}

describe(WERFT_PROGRESS_TOOL, () => {
  test("each call is the whole note, of the call's own session", async () => {
    const { tool, write, written } = world();
    expect(tool.name).toBe(WERFT_PROGRESS_TOOL);
    expect(tool.writes).toBe(true);
    const steps = [
      { title: "Find the cause", state: "done" },
      { title: "Check staging", state: "left" },
    ];
    await write({ steps, blocked_on: "staging" });
    await write({ steps: [steps[0]], changed: "Retries three times." });
    const none = { plan: null, changed: null, learned: null, blockedOn: null };
    expect(written).toEqual([
      [CALL, { ...none, steps, now: "Check staging", blockedOn: "staging" }],
      [
        CALL,
        {
          ...none,
          steps: [steps[0]],
          now: "Find the cause",
          changed: "Retries three times.",
        },
      ],
    ] as never);
  });

  test("the answer says when the step under way is to be written as done", async () => {
    const { write } = world();
    const answered = async (...states: string[]) => {
      const { content } = await write({
        steps: states.map((state) => ({ title: "a step", state })),
      });
      return (content as { text: string }[])[0]?.text;
    };
    const between = await answered("done", "now", "left");
    expect(between).toContain("step 2 of 3");
    expect(between).toContain("beside the first call of the next step");
    const last = await answered("done", "done", "now");
    expect(last).toContain("step 3 of 3");
    expect(last).toContain("before you write your answer");
    for (const states of [["done", "done"], ["now"]]) {
      expect(await answered(...states)).toBe("The note is updated.");
    }
  });

  test("asked to tell the person now, it keeps the note alike", async () => {
    const { write, written } = world();
    await write({ steps: step("load test") });
    const told = await write({ steps: step("load test"), tell_now: true });
    expect(told.isError ?? false).toBe(false);
    expect(written[1]).toEqual(written[0] as (typeof written)[number]);
  });

  test("an engine an earlier release started writes its `now`, or its `plan`, as one step", async () => {
    const { write, written } = world();
    await write({ plan: "Retry three times." });
    await write({ now: "checking staging", learned: "It retries once." });
    expect(written.map(([, { steps, learned }]) => [steps, learned])).toEqual([
      [[{ title: "Retry three times.", state: "now" }], null],
      [[{ title: "checking staging", state: "now" }], "It retries once."],
    ]);
  });

  test("a title is plain text on one line, and is hidden as it then reads", async () => {
    const { value } = fakeSecrets()[0] as { value: string };
    const { write, written } = world();
    const titles = [
      "Run\n  `bun test`\tagain",
      "**Fix** the __init__ file",
      "```",
      `Use ${value.slice(0, 8)}\`${value.slice(8)}`,
    ];
    await write({ steps: titles.map((title) => ({ title, state: "done" })) });
    const shown = written[0]?.[1].steps?.map(({ title }) => title) ?? [];
    expect(shown.slice(0, 3)).toEqual([
      "Run bun test again",
      "Fix the __init__ file",
      "```",
    ]);
    expect(shown[3]?.includes(value)).toBe(false);
  });

  test("a list longer than Slack draws is refused, saying what to do", async () => {
    const { write, written } = world();
    const list = (length: number) => ({
      steps: Array.from({ length }, (_, n) => ({
        title: `Step ${n}`,
        state: "left",
      })),
    });
    const refused = await write(list(PROGRESS_STEPS_MAX + 1));
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain(
      "At most 50 steps: join those that belong together",
    );
    expect(written).toEqual([]);
    await write(list(PROGRESS_STEPS_MAX));
    expect(written[0]?.[1].steps).toHaveLength(PROGRESS_STEPS_MAX);
  });

  test("[보안] no part keeps what looks like a secret", async () => {
    for (const { value } of fakeSecrets()) {
      const said = `the key is ${value} here`;
      for (const part of [
        { steps: step(said) },
        { changed: said },
        { learned: said },
      ]) {
        const { write, written } = world();
        await write({ steps: step("reading"), ...part });
        expect(JSON.stringify(written).includes(value)).toBe(false);
        // A key longer than a step's title may be is refused with it.
        expect(written.length).toBe(
          "steps" in part && said.length > PROGRESS_STEP_TITLE_MAX ? 0 : 1,
        );
      }
    }
    const { write, written } = world();
    await write({ steps: step(`it reads ${REDACTED} there`) });
    expect(written[0]?.[1].now).toBe("it reads [Hidden value] there");
  });

  test("a part too long for the post, or a note that says nothing of now, is refused and not cut", async () => {
    const { write, written } = world();
    const long = "가".repeat(PROGRESS_TEXT_MAX);
    const title = "가".repeat(PROGRESS_STEP_TITLE_MAX);
    const steps = step(title);
    for (const args of [
      { steps: step(`${title}가`) },
      { steps, changed: `${long}가` },
      { changed: "retries" },
      { steps: [] },
      { steps: step(" ") },
      { steps: [{ title, state: "running" }] },
      { steps, status: "running" },
    ]) {
      const refused = await write(args).catch(() => ({ isError: true }));
      expect(refused.isError).toBe(true);
    }
    expect(written).toEqual([]);
    expect((await write({ steps, changed: long })).isError ?? false).toBe(
      false,
    );
  });

  test("a call whose turn is over is told so", async () => {
    const { write } = world(false);
    expect(await write({ steps: step("still going") })).toMatchObject({
      isError: true,
    });
  });
});
