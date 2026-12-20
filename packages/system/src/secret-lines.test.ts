import { expect, test } from "bun:test";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";

import { secretLikeLines } from "./secret-lines.ts";

const shapes = () =>
  fakeSecrets().filter((fake) => fake.shape !== "private_key");

const privateKey = () => {
  const fake = fakeSecrets().find((found) => found.shape === "private_key");
  const [begin = "", body = ""] = fake?.value.split("\n") ?? [];
  return { begin, body, end: begin.replace("BEGIN", "END") };
};

test("every secret shape is found on its own line and nothing else is", () => {
  for (const fake of shapes()) {
    const text = ["# Rules", "Be kind.", `use ${fake.value} here`, "Done."];
    expect(secretLikeLines(text.join("\n"))).toEqual({
      lines: [3],
      masked: "# Rules\nBe kind.\n[REDACTED]\nDone.",
    });
  }
});

test("each line that holds one is listed and replaced, whatever the line break", () => {
  const [a, b] = shapes();
  const text = `${a?.value}\r\nplain\r${b?.value}\nplain\n\nname=${a?.value}\n`;
  expect(secretLikeLines(text)).toEqual({
    lines: [1, 3, 6],
    masked: "[REDACTED]\r\nplain\r[REDACTED]\nplain\n\n[REDACTED]\n",
  });
});

test("a value after a sensitive name and a URL login count", () => {
  const word = crypto.randomUUID();
  expect(
    secretLikeLines(`password=${word}\nsee https://user:${word}@host/x\nok`),
  ).toEqual({ lines: [1, 2], masked: "[REDACTED]\n[REDACTED]\nok" });
});

test("a private key block counts at its first line and is replaced to its last", () => {
  const { begin, body, end } = privateKey();
  expect(
    secretLikeLines(["intro", begin, body, body, end, "after"].join("\n")),
  ).toEqual({
    lines: [2],
    masked: [
      "intro",
      "[REDACTED]",
      "[REDACTED]",
      "[REDACTED]",
      "[REDACTED]",
      "after",
    ].join("\n"),
  });
  // Without an end line, the rest of the text is the block.
  expect(secretLikeLines([begin, body, "after"].join("\n")).masked).toBe(
    "[REDACTED]\n[REDACTED]\n[REDACTED]",
  );
});

test("a key block on one line ends there, and one that begins as another ends stays hidden", () => {
  const { begin, body, end } = privateKey();
  expect(secretLikeLines(`${begin}${body}${end}\nafter`).masked).toBe(
    "[REDACTED]\nafter",
  );
  expect(
    secretLikeLines([begin, `${end}${begin}`, body, end, "after"].join("\n"))
      .masked,
  ).toBe("[REDACTED]\n[REDACTED]\n[REDACTED]\n[REDACTED]\nafter");
});

test("text with nothing secret-shaped gives no lines and stays as it is", () => {
  const text = "Answer in Korean.\r\n\r\nNever print tokens.";
  expect(secretLikeLines(text)).toEqual({ lines: [], masked: text });
});
