import { expect, test } from "bun:test";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";

import { secretLikeLines } from "./secret-lines.ts";

const shapes = () =>
  fakeSecrets().filter((fake) => fake.shape !== "private_key");

test("every secret shape is found on its own line and nothing else is", () => {
  for (const fake of shapes()) {
    const text = ["# Rules", "Be kind.", `use ${fake.value} here`, "Done."];
    expect(secretLikeLines(text.join("\n"))).toEqual([3]);
  }
});

test("each line that holds one is listed, whatever the line break", () => {
  const [a, b] = shapes();
  const text = `${a?.value}\r\nplain\r${b?.value}\nplain\n\nname=${a?.value}`;
  expect(secretLikeLines(text)).toEqual([1, 3, 6]);
});

test("a value after a sensitive name and a URL login count", () => {
  const word = crypto.randomUUID();
  expect(
    secretLikeLines(`password=${word}\nsee https://user:${word}@host/x\nok`),
  ).toEqual([1, 2]);
});

test("a private key block is found at its first line", () => {
  const key = fakeSecrets().find((fake) => fake.shape === "private_key");
  expect(secretLikeLines(`intro\n${key?.value}`)).toEqual([2]);
});

test("text with nothing secret-shaped gives no lines", () => {
  expect(secretLikeLines("Answer in Korean.\n\nNever print tokens.")).toEqual(
    [],
  );
});
