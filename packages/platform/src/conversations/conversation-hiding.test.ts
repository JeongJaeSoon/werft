import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { hidingRefOf } from "./conversation-hiding.ts";

const CONSOLE = "https://werft.example.invalid";
const agent = randomUUID();
const topic = randomUUID();
const dm = (after: string) => `${CONSOLE}/dm/${agent}${after}`;

test.each([
  ["its own link", dm(`?topic=${topic}`)],
  ["with the list beside it", dm(`?topic=${topic}&threads=true`)],
  ["after another parameter", dm(`?threads=true&topic=${topic}`)],
  ["with a file open", dm(`?file=${randomUUID()}&topic=${topic}#end`)],
  ["the team's talk", dm(`?tab=team&topic=${topic}`)],
  ["a thread of the team's talk", dm(`?tab=team&session=${topic}`)],
  [
    "in capitals, with spaces around",
    ` ${dm(`?topic=${topic}`)} `.replace(topic, topic.toUpperCase()),
  ],
  ["a session's address", `${CONSOLE}/sessions/${topic}?tab=activity`],
  ["a bare id", topic],
])("an address names the conversation: %s", (_name, pasted) => {
  expect(hidingRefOf(pasted)).toEqual({ by: "id", id: topic });
});

// The agent's id is there, and names no conversation of whoever pastes it.
test.each([
  ["no thread", ""],
  ["only the list", "?threads=true"],
  ["a file alone", `?file=${topic}`],
  ["an empty thread", "?topic="],
  ["a cut thread", `?topic=${topic.slice(0, 20)}`],
  ["a cut thread before a file", `?topic=${topic.slice(0, 20)}&file=${topic}`],
])(
  "a 1:1's address that names no conversation finds none: %s",
  (_name, after) => {
    expect(hidingRefOf(dm(after))).toBeNull();
  },
);
