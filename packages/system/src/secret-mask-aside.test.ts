import { expect, spyOn, test } from "bun:test";
import {
  fakeSecret,
  slowToSearch,
  unsaid,
  whileChecksFail,
} from "@werft-ai/testkit/secret-shapes";
import { maskSecretShapes } from "./redaction.ts";
import { SecretFilterError } from "./secret-filter.ts";
import { maskForReader } from "./secret-mask.ts";
import {
  checkedAside,
  maskSecretShapesAside,
  type SearchThread,
  TURN_LIMIT_MS,
} from "./secret-mask-aside.ts";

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

test("what the thread itself could not check is thrown, and the next is checked", async () => {
  const tooLong = "a ".repeat(9 * 1024 * 1024);
  await whileChecksFail(async () => {
    // The first text sends both to the thread, which refuses the second.
    await expect(
      maskSecretShapesAside([`${prose}${pat}`, tooLong]),
    ).rejects.toMatchObject({ code: "INPUT_TOO_LARGE" });
    const [shown] = await maskSecretShapesAside([`${prose}${pat}`]);
    expect(unsaid(shown ?? "", pat)).toBe(`${prose}[REDACTED]`);
  });
});

test("a text that waited too long for its turn is thrown, not kept in line", async () => {
  let now = 0;
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  let runs = 0;
  const thread: SearchThread = {
    run: async ({ queries }) => {
      runs += 1;
      now += TURN_LIMIT_MS + 1;
      return { answer: { found: queries.map(() => []) } };
    },
  };
  try {
    const [first, second] = await whileChecksFail(() =>
      Promise.allSettled(
        ["a", "b"].map((name) =>
          checkedAside(() => maskForReader(`${prose}${name}`), thread),
        ),
      ),
    );
    expect(first).toEqual({ status: "fulfilled", value: `${prose}a` });
    expect(second).toMatchObject({ reason: { code: "TIME_LIMIT" } });
    expect(runs).toBe(1);
  } finally {
    clock.mockRestore();
  }
});

const prose = "An ordinary line of an answer.\n".repeat(200);

test("a text this thread has no time for arrives, with its secret hidden", async () => {
  const shown = await whileChecksFail(() =>
    checkedAside(() => maskForReader({ a: prose, b: [`${prose}${pat}`] })),
  );
  expect(unsaid(JSON.stringify(shown), pat)).toBe(
    JSON.stringify({ a: prose, b: [`${prose}[Hidden key: GitHub]`] }),
  );
});

test("a text masked, cut and masked again is checked in each of its forms", async () => {
  const shown = await whileChecksFail(() =>
    checkedAside(() => {
      const cut = maskForReader(`${prose}${pat}`).slice(prose.length - 5);
      return maskForReader(`${cut} and ${pat}`);
    }),
  );
  expect(unsaid(shown, pat)).toBe(
    "wer.\n[Hidden key: GitHub] and [Hidden key: GitHub]",
  );
});

test.each([
  ["runs out of its time", { answer: { failed: "TIME_LIMIT" } }],
  ["is ended", { unanswered: "timeout" }],
  ["breaks", { unanswered: "broke" }],
  ["leaves a text out of its answer", { answer: { found: [] } }],
] satisfies [string, Awaited<ReturnType<SearchThread["run"]>>][])(
  "nothing is given when the thread %s as well",
  async (_, said) => {
    const thread: SearchThread = { run: async () => said };
    const shown = whileChecksFail(() =>
      checkedAside(() => maskForReader(`${prose}${pat}`), thread),
    );
    await expect(shown).rejects.toBeInstanceOf(SecretFilterError);
  },
);
