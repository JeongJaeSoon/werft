import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { inProcessPushScanner } from "../../testing/push-scan.ts";
import { createWrittenTextCheck } from "./written-text.ts";

const secret = randomBytes(20).toString("hex");

function check(state: Parameters<typeof inProcessPushScanner>[0] = {}) {
  const logged: unknown[] = [];
  const checked = createWrittenTextCheck({
    scanner: inProcessPushScanner({ secrets: [secret], ...state }),
    logger: { warn: (...line) => logged.push(line) },
  });
  return {
    logged,
    ask: (written: Parameters<typeof checked>[0]) =>
      checked(written, "session"),
  };
}

describe("a text for GitHub", () => {
  test("says where a secret is by the argument and its line, and never the value", async () => {
    const { ask } = check();
    const refused = await ask({
      title: `fix ${secret}`,
      summary: `one\ntwo ${secret}`,
      changes: ["a", `b\n${secret}`],
      testing: undefined,
    });
    expect(refused).toEqual({
      refusal: "secret_found",
      places: [
        "title line 1 (test-secret)",
        "summary line 2 (test-secret)",
        "changes[1] line 2 (test-secret)",
      ],
    });
    expect(JSON.stringify(refused)).not.toContain(secret);
  });

  test("a secret split over two arguments is found where it starts", async () => {
    const { ask } = check({ secrets: ["first half\nsecond half"] });
    expect(
      await ask({ summary: "a first half", changes: ["second half b"] }),
    ).toEqual({
      refusal: "secret_found",
      places: ["summary line 1 (test-secret)"],
    });
  });

  test("each of a workflow's inputs is checked, one split over two of them too", async () => {
    const { ask } = check({ secrets: [secret, "first half\nsecond half"] });
    expect(
      await ask({ inputs: { a: "ok", b: `x\n${secret}`, c: secret } }),
    ).toEqual({
      refusal: "secret_found",
      places: [
        "inputs.b line 2 (test-secret)",
        "inputs.c line 1 (test-secret)",
      ],
    });
    expect(
      await ask({ inputs: { a: "a first half", b: "second half b" } }),
    ).toEqual({
      refusal: "secret_found",
      places: ["inputs.a line 1 (test-secret)"],
    });
    expect(await ask({ inputs: { a: "ok" } })).toBeNull();
    expect(await ask({ inputs: {} })).toBeNull();
  });

  test("goes when it holds none, and one with no text is not scanned", async () => {
    const scanned: string[] = [];
    const { ask } = check({ scanned });
    expect(await ask({ body: "nothing here" })).toBeNull();
    expect(scanned).toHaveLength(1);
    expect(await ask({ title: undefined, changes: [] })).toBeNull();
    expect(scanned).toHaveLength(1);
  });

  test("does not go when the scan broke off or threw", async () => {
    for (const answer of [
      () => ({ kind: "failed", reason: "timeout" }) as const,
      () => {
        throw new Error("no scanner");
      },
    ]) {
      const { ask, logged } = check({ answer });
      expect(await ask({ body: "text" })).toEqual({
        refusal: "secret_check_unfinished",
      });
      expect(logged).toHaveLength(1);
    }
  });
});
