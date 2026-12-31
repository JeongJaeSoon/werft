import { expect, test } from "bun:test";
import { randomInt } from "node:crypto";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { lookAroundChannelInput } from "../routines/look-around-channel-reads.ts";
import {
  LOOK_AROUND_RUN_FIRST_LINE,
  PERSON_ROUTINE_RUN_FIRST_LINE,
  QUIET_ROUTINE_RUN_FIRST_LINE,
  ROUTINE_RUN_FIRST_LINE,
} from "../routines/routine-pass.ts";
import { holdsRunInput, withRunWordsShown } from "./shown-run-words.ts";

const rules = companyRules({ name: "고객 번호", regex: /C-\d+/g });
const customer = `C-${randomInt(1000, 10_000)}`;
const MARK = "[Hidden value: 고객 번호]";
const shown = <T extends { message: string }>(turns: T[], by = rules) =>
  withRunWordsShown(async () => by, "session-1", turns);

test("what a routine asked its run is read with what a rule finds hidden, and what a person asked as they wrote it", async () => {
  const routine = { id: "r", name: "daily" } as never;
  const person = { message: `Ask about ${customer}` };
  expect(
    await shown([
      person,
      {
        ...person,
        routine,
        person_message: `Look up ${customer}`,
        brief: { goal: `Look up ${customer}` } as never,
      },
    ]),
  ).toEqual([
    person,
    {
      message: `Ask about ${MARK}`,
      routine,
      person_message: `Look up ${MARK}`,
      brief: { goal: `Look up ${MARK}` } as never,
    },
  ]);
});

test("a turn that took a run's input on is read as the run's own", async () => {
  for (const line of [
    ROUTINE_RUN_FIRST_LINE,
    LOOK_AROUND_RUN_FIRST_LINE,
    PERSON_ROUTINE_RUN_FIRST_LINE,
    QUIET_ROUTINE_RUN_FIRST_LINE,
    lookAroundChannelInput("C1", "look"),
  ]) {
    expect(holdsRunInput(`Go on with: ${line}`)).toBe(true);
    const [turn] = await shown([{ message: `${line}\n\n${customer}` }]);
    expect(turn?.message).toBe(`${line}\n\n${MARK}`);
  }
});

test("what could not be checked is withheld", async () => {
  const failing = {
    ...rules,
    find: () => Promise.reject(new Error("not read")),
  };
  const [turn] = await shown(
    [
      {
        message: `Ask about ${customer}`,
        person_message: customer,
        routine: { id: "r" } as never,
      },
    ],
    failing,
  );
  expect(turn as unknown).toEqual({
    message: "[This text is not shown: it could not be checked for secrets]",
    routine: { id: "r" } as never,
  });
});
