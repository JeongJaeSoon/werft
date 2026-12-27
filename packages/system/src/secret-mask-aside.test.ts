import { expect, test } from "bun:test";
import {
  fakeSecret,
  slowToSearch,
  unsaid,
} from "@werft-ai/testkit/secret-shapes";
import { maskSecretShapes } from "./redaction.ts";
import { maskSecretShapesAside } from "./secret-mask-aside.ts";

const pat = fakeSecret("github-pat");

/** `run`, and the longest this process's event loop stood still meanwhile. */
async function longestHold<T>(run: () => Promise<T>) {
  let longest = 0;
  let last = performance.now();
  const tick = () => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  };
  const ticking = setInterval(tick, 5);
  const result = await run();
  clearInterval(ticking);
  tick();
  return { result, longest };
}

test("masks as the direct way does, each text in its place", async () => {
  const texts = ["one", "", `a ${pat} b`];
  const masked = await maskSecretShapesAside(texts);
  expect(masked.map((text) => unsaid(text, pat))).toEqual(
    texts.map(maskSecretShapes),
  );
});

test("reads a text that is slow or large to its end, and holds nobody up", async () => {
  expect(() => maskSecretShapes(slowToSearch(120_000))).toThrow();
  const texts = [
    `${slowToSearch(60_000)} ${slowToSearch(60_000)} ${pat}`,
    `${"lorem ipsum dolor\n".repeat(50_000)}${pat}`,
  ];
  for (const text of texts) {
    const { result, longest } = await longestHold(() =>
      maskSecretShapesAside([text, "after"]),
    );
    expect(result[0]?.includes(pat)).toBe(false);
    expect(result[0]?.endsWith("[REDACTED]")).toBe(true);
    expect(result[1]).toBe("after");
    expect(longest).toBeLessThan(400);
  }
}, 20_000);

test("several at once are each answered with their own", async () => {
  const large = "lorem ipsum dolor\n".repeat(20_000);
  const answers = await Promise.all(
    ["a", "b", "c"].map((name) => maskSecretShapesAside([`${large}${name}`])),
  );
  expect(answers.map(([text]) => text?.at(-1))).toEqual(["a", "b", "c"]);
});

test("a text that cannot be checked on the thread either is thrown", async () => {
  const tooLong = "a ".repeat(17 * 1024 * 1024);
  await expect(maskSecretShapesAside([tooLong])).rejects.toMatchObject({
    code: "INPUT_TOO_LARGE",
  });
});
