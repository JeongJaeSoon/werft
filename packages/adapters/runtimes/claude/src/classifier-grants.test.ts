import { describe, expect, test } from "bun:test";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { CARRIED, ClassifierGrants } from "./classifier-grants.ts";

describe("a grant handed to a call", () => {
  function reserved() {
    const grants = new ClassifierGrants();
    const allowed = grants.keyOf("Bash", { command: "ls" }, undefined);
    const changed = grants.keyOf("Bash", { command: "ls -a" }, undefined);
    if (allowed === null || changed === null) throw new Error("no key");
    const approval = { localId: "local", inputHash: "a".repeat(64) };
    grants.allow(allowed, approval);
    expect(grants.reserve(allowed, "toolu_1")).toBe(true);
    return { grants, allowed, changed, approval };
  }

  test("is spent by that call with the arguments it was allowed for", () => {
    const { grants, allowed, approval } = reserved();
    expect(grants.take("toolu_1", allowed)).toEqual(approval);
  });

  test("is dropped, unspent, when the call's arguments are no longer those", () => {
    const { grants, allowed, changed } = reserved();
    expect(grants.take("toolu_1", changed)).toBeUndefined();
    expect(grants.take("toolu_1", allowed)).toBeUndefined();
  });
});

describe("an allow carried from a parked turn", () => {
  const INPUT = { command: "ls" };

  function carried() {
    const grants = new ClassifierGrants();
    grants.carry(
      { refusedCallAllows: [approvalInputHash("Bash", INPUT)] },
      { midAnswer: false },
    );
    const key = grants.keyOf("Bash", INPUT, undefined);
    if (key === null) throw new Error("no key");
    return { grants, key };
  }

  test("is handed to the main thread's next call with those arguments, once, and is the host's to answer", () => {
    const { grants, key } = carried();
    expect(grants.reserve(key, "toolu_1")).toBe(true);
    expect(grants.reserve(key, "toolu_2")).toBe(false);
    expect(grants.take("toolu_1", key)).toBe(CARRIED);
    expect(grants.reserve(key, "toolu_3")).toBe(false);
  });

  test("is not handed to a call with other arguments, another tool's, or a subagent's", () => {
    const { grants } = carried();
    for (const other of [
      grants.keyOf("Bash", { command: "ls -a" }, undefined),
      grants.keyOf("Read", INPUT, undefined),
      grants.keyOf("Bash", INPUT, "agent-1"),
    ]) {
      if (other === null) throw new Error("no key");
      expect(grants.reserve(other, "toolu_1")).toBe(false);
    }
  });

  test("ends with its turn, spent or not", () => {
    const { grants, key } = carried();
    grants.turnEnded({ unprompted: false });
    expect(grants.reserve(key, "toolu_1")).toBe(false);
  });

  test("a carried refusal is of the same call, whichever agent makes it, not of other arguments or another tool's", () => {
    const grants = new ClassifierGrants();
    grants.carry(
      { refusedCalls: [{ inputHash: approvalInputHash("Bash", INPUT) }] },
      { midAnswer: false },
    );
    expect(
      [
        grants.keyOf("Bash", INPUT, undefined),
        grants.keyOf("Bash", { command: "ls -a" }, undefined),
        grants.keyOf("Read", INPUT, undefined),
        grants.keyOf("Bash", INPUT, "agent-1"),
      ].map((key) => key !== null && grants.refusalOf(key) !== undefined),
    ).toEqual([true, false, false, true]);
  });

  test("an allow carried for a call a subagent was refused for want of an answer runs it once for the main thread, and stands refused to nobody after", () => {
    const { grants, key } = carried();
    const subagents = grants.keyOf("Bash", INPUT, "agent-1") as string;
    grants.refuseByPeople(subagents, "No answer arrived in time");
    grants.carry(
      { refusedCallAllows: [approvalInputHash("Bash", INPUT)] },
      { midAnswer: true },
    );
    expect(grants.refusalOf(key)).toBeUndefined();
    expect(grants.reserve(key, "toolu_1")).toBe(true);
    // Until the host says the allow counts, it is refused to every agent.
    expect(grants.refusalOf(subagents)).toBeDefined();
    grants.confirmed(key);
    expect(grants.refusalOf(subagents)).toBeUndefined();
  });

  test("an allow carried after the run itself refused the call for want of an answer takes that refusal's place", () => {
    const grants = new ClassifierGrants();
    const key = grants.keyOf("Bash", INPUT, undefined);
    if (key === null) throw new Error("no key");
    grants.refuseByPeople(key, "No answer arrived in time");
    grants.carry(
      {
        refusedCallAllows: [approvalInputHash("Bash", INPUT)],
        refusedCalls: [{ inputHash: "b".repeat(64) }],
      },
      { midAnswer: false },
    );
    expect(grants.refusalOf(key)).toBeUndefined();
    expect(grants.reserve(key, "toolu_1")).toBe(true);
  });

  test.each([
    [
      "denied",
      "A person was asked about this same call before, and denied it.",
    ],
    [
      "expired",
      "A person was asked about this same call before, and nobody answered in time.",
    ],
    [
      "withdrawn",
      "The person who allowed this same call before may no longer approve here.",
    ],
    [
      undefined,
      "A person was asked about this same call before, and denied it or did not answer in time.",
    ],
  ] as const)(
    "the model is told how a carried refusal came (%s), and to say why and ask instead of repeating it",
    (outcome, said) => {
      const grants = new ClassifierGrants();
      const inputHash = approvalInputHash("Bash", INPUT);
      grants.carry(
        { refusedCalls: [{ inputHash, outcome }] },
        { midAnswer: false },
      );
      const key = grants.keyOf("Bash", INPUT, undefined) as string;
      expect(grants.refusalOf(key)).toBe(
        `${said} It was not run, and the same call stays refused until a person sends a new message. Do not make it again: if you still need it, tell them why and ask.`,
      );
    },
  );
});
