import { describe, expect, test } from "bun:test";
import { approvalInputHash } from "@werft-ai/runtime-core";
import {
  CARRIED,
  ClassifierGrants,
  classifierLimitOf,
  ELSEWHERE,
  TELL_PLAINLY,
} from "./classifier-grants.ts";

/** A call made at the top of the workspace, where the allows here are for. */
const HERE = (folder: string | null | undefined) => folder === ".";
const THERE = (folder: string | null | undefined) => folder === "there";

describe("allows of one call, given for two folders", () => {
  const input = { command: "ls" };
  const inputHash = approvalInputHash("Bash", input);

  function both() {
    const grants = new ClassifierGrants();
    grants.carry(
      {
        refusedCallAllows: [
          { inputHash, folder: "." },
          { inputHash, folder: "there" },
        ],
      },
      { midAnswer: false },
    );
    return { grants, key: grants.keyOf("Bash", input, undefined) as string };
  }

  test("each is handed to the call made in its own folder, once", () => {
    const { grants, key } = both();
    expect(grants.reserve(key, "toolu_1", THERE)).toBe(true);
    expect(grants.take("toolu_1", key)).toBe(CARRIED);
    grants.confirmed(key);
    expect(grants.reserve(key, "toolu_2", HERE)).toBe(true);
    expect(grants.take("toolu_2", key)).toBe(CARRIED);
    grants.confirmed(key);
    expect(grants.reserve(key, "toolu_3", HERE)).toBe(false);
  });

  test("a call made in neither goes to a person, and spends neither", () => {
    const { grants, key } = both();
    expect(grants.reserve(key, "toolu_1", () => false)).toBe(true);
    expect(grants.take("toolu_1", key)).toBe(ELSEWHERE);
    expect(grants.refusalOf(key)).toBeUndefined();
    expect(grants.reserve(key, "toolu_2", HERE)).toBe(true);
    expect(grants.take("toolu_2", key)).toBe(CARRIED);
  });
});

describe("a grant handed to a call", () => {
  function reserved() {
    const grants = new ClassifierGrants();
    const allowed = grants.keyOf("Bash", { command: "ls" }, undefined);
    const changed = grants.keyOf("Bash", { command: "ls -a" }, undefined);
    if (allowed === null || changed === null) throw new Error("no key");
    const approval = { localId: "local", inputHash: "a".repeat(64) };
    grants.allow(allowed, approval, ".");
    expect(grants.reserve(allowed, "toolu_1", HERE)).toBe(true);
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
  const inputHash = approvalInputHash("Bash", INPUT);
  const ALLOWS = [{ inputHash, folder: "." }];

  function carried() {
    const grants = new ClassifierGrants();
    grants.carry({ refusedCallAllows: ALLOWS }, { midAnswer: false });
    const key = grants.keyOf("Bash", INPUT, undefined);
    if (key === null) throw new Error("no key");
    return { grants, key };
  }

  test("is handed to the main thread's next call with those arguments, once, and is the host's to answer", () => {
    const { grants, key } = carried();
    expect(grants.reserve(key, "toolu_1", HERE)).toBe(true);
    expect(grants.reserve(key, "toolu_2", HERE)).toBe(false);
    expect(grants.take("toolu_1", key)).toBe(CARRIED);
    expect(grants.reserve(key, "toolu_3", HERE)).toBe(false);
  });

  test("is not handed to a call with other arguments or another tool's", () => {
    const { grants } = carried();
    for (const other of [
      grants.keyOf("Bash", { command: "ls -a" }, undefined),
      grants.keyOf("Read", INPUT, undefined),
      grants.keyOf("Read", INPUT, "agent-1"),
    ]) {
      if (other === null) throw new Error("no key");
      expect(grants.reserve(other, "toolu_1", HERE)).toBe(false);
    }
  });

  test("is handed once to the same call of whichever agent makes it first: the turn a subagent asked in is over", () => {
    const { grants, key } = carried();
    const woken = grants.keyOf("Bash", INPUT, "agent-1");
    if (woken === null) throw new Error("no key");
    expect(grants.reserve(woken, "toolu_1", HERE)).toBe(true);
    expect(grants.take("toolu_1", woken)).toBe(CARRIED);
    for (const next of [woken, key]) {
      expect(grants.reserve(next, "toolu_2", HERE)).toBe(false);
    }
  });

  test("ends with its turn, spent or not", () => {
    const { grants, key } = carried();
    grants.turnEnded({ unprompted: false });
    expect(grants.reserve(key, "toolu_1", HERE)).toBe(false);
  });

  test("a carried refusal is of the same tool and arguments", () => {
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

  test("an allow carried for a call refused for want of an answer runs it once and ends the refusal", () => {
    const { grants, key } = carried();
    const subagents = grants.keyOf("Bash", INPUT, "agent-1") as string;
    grants.refuseByPeople(subagents, "No answer arrived in time");
    grants.carry({ refusedCallAllows: ALLOWS }, { midAnswer: true });
    expect(grants.refusalOf(key)).toBeUndefined();
    expect(grants.reserve(key, "toolu_1", HERE)).toBe(true);
    // Until the host says the allow counts, the refusal stands.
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
        refusedCallAllows: ALLOWS,
        refusedCalls: [{ inputHash: "b".repeat(64) }],
      },
      { midAnswer: false },
    );
    expect(grants.refusalOf(key)).toBeUndefined();
    expect(grants.reserve(key, "toolu_1", HERE)).toBe(true);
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
      grants.carry(
        { refusedCalls: [{ inputHash, outcome }] },
        { midAnswer: false },
      );
      const key = grants.keyOf("Bash", INPUT, undefined) as string;
      expect(grants.refusalOf(key)).toBe(
        `${said} It was not run, and the same call stays refused until a person sends a new message. Do not make it again: if you still need it, tell them why and ask. ${TELL_PLAINLY}`,
      );
    },
  );
});

describe("the engine's notice at a denial limit", () => {
  const ASKS = "Please review the transcript before continuing.";

  test.each([
    ["3 consecutive actions were blocked.", "in_a_row", 3],
    ["20 actions were blocked this session.", "in_all", 20],
  ] as const)("%s is read apart from the reason", (notice, kind, count) => {
    const reason = "Deletes files.\n\nNobody asked for it.";
    expect(
      classifierLimitOf(
        `${notice} ${ASKS}\n\nLatest blocked action: ${reason}`,
      ),
    ).toEqual({ kind, count, reason });
  });

  test.each([
    "Deletes files.",
    `Three actions in a row were blocked. ${ASKS}\n\nLatest blocked action: x`,
    "3 consecutive actions were blocked. Look again.\n\nLatest blocked action: x",
    `3 consecutive actions were blocked. ${ASKS}`,
    `3 consecutive actions were blocked. ${ASKS}\n\nLatest blocked action: `,
    `It said: 3 consecutive actions were blocked. ${ASKS}\n\nLatest blocked action: x`,
  ])("words it does not know are no notice: %s", (reason) => {
    expect(classifierLimitOf(reason)).toBeUndefined();
  });
});
