import { describe, expect, test } from "bun:test";
import { PROGRESS_TEXT_MAX, type ProgressNoteText } from "@werft-ai/contracts";
import { REDACTED } from "@werft-ai/system";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import {
  type ProgressCall,
  progressPart,
  WERFT_PROGRESS_TOOL,
} from "./progress.ts";

const CALL = { sessionId: "session-1", attemptId: "att-1", requestId: "req-1" };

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
    await write({ plan: "Retry three times." });
    await write({ now: "checking staging", blocked_on: "staging" });
    const none = {
      plan: null,
      now: null,
      changed: null,
      learned: null,
      blockedOn: null,
    };
    expect(written).toEqual([
      [CALL, { ...none, plan: "Retry three times." }],
      [CALL, { ...none, now: "checking staging", blockedOn: "staging" }],
    ]);
  });

  test("[보안] no part keeps what looks like a secret", async () => {
    for (const { value } of fakeSecrets()) {
      for (const part of ["plan", "now", "changed", "learned"] as const) {
        const { write, written } = world();
        await write({ now: "reading", [part]: `the key is ${value} here` });
        expect(JSON.stringify(written).includes(value)).toBe(false);
        expect(written).toHaveLength(1);
      }
    }
    const { write, written } = world();
    await write({ now: `it reads ${REDACTED} there` });
    expect(written[0]?.[1].now).toBe("it reads [Hidden value] there");
  });

  test("a part too long for the post, or a note that says nothing of now, is refused and not cut", async () => {
    const { write, written } = world();
    const long = "가".repeat(PROGRESS_TEXT_MAX);
    for (const args of [
      { now: `${long}가` },
      { changed: "retries" },
      { now: " " },
      { now: "x", status: "running" },
    ]) {
      const refused = await write(args).catch(() => ({ isError: true }));
      expect(refused.isError).toBe(true);
    }
    expect(written).toEqual([]);
    expect((await write({ now: long })).isError ?? false).toBe(false);
  });

  test("a call whose turn is over is told so", async () => {
    const { write } = world(false);
    expect(await write({ now: "still going" })).toMatchObject({
      isError: true,
    });
  });
});
